"""One-off probe. Run from the repository root with disposable, booted simulator UDIDs."""
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
output = Path("artifacts/gesture-replay").resolve()


def run(*args, **options):
    return subprocess.check_output(args, text=True, **options).strip()


def inject(path, before, after):
    code = path.read_text()
    if code.count(before) != 1:
        raise ValueError(f"Check probe location in {path.name}: {before}")
    path.write_text(code.replace(before, after))


def prepare(scratch):
    sdk = scratch / "sdk/ios/Sources"
    ui = sdk / "MobileUseUIKit"
    # Keep the production targets and Demo free of export features.
    for path in ["sdk/ios/Sources", "demos/ios/Sources", "e2e/ios", "e2e/shared"]:
        shutil.copytree(path, scratch / path, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".build"))
    for path in ["Package.swift", "demos/ios/Package.swift", "demos/ios/scenarios.json"]:
        shutil.copy(path, scratch / path)
    for name in ["Observation.swift", "Probe.swift"]:
        shutil.copy(here / name, ui)
    package = scratch / "Package.swift"
    package.write_text(package.read_text().split("        .testTarget(")[0] + "    ]\n)\n")
    # Reject virtual accessibility elements before applying SDK policies.
    inject(ui / "AccessibilityElements.swift", "let key = ObjectIdentifier(object)",
           'Probe.shared.rejectVirtualElement()\n            let key = ObjectIdentifier(object)')
    inject(ui / "UIKitSnapshot.swift", "let first = windows[0]", "Probe.shared.windows(windows)\n        let first = windows[0]")
    graph = ui / "SwiftUIAttributeGraph.swift"
    for before, after in [
        ("let graph = try graphObjects(host)", "Probe.shared.begin(host)\n        let graph = try graphObjects(host)"),
        ("guard SwiftUIRecord.includes(flags: flags(element)", """Probe.shared.push(flags(element), id != nilAttribute, meta != 0)
        defer { Probe.shared.pop() }
        guard SwiftUIRecord.includes(flags: flags(element)"""),
        ("let properties = try properties(element)", """Probe.shared.primary(value, type, weakAttribute)
        let properties = try properties(element)"""),
        ("let identity = resolve(weakAttribute) == id", """let matches = resolve(weakAttribute) == id
        Probe.shared.resolved(matches)
        let identity = matches"""),
        ("try SwiftUIRecord.readProperty(name, mask: mask, into: &result) {", """Probe.shared.key(name)
            try SwiftUIRecord.readProperty(name, mask: mask, into: &result) {"""),
        ("try load(valueAttribute(item), valueMetadata(item))", """let raw = try load(valueAttribute(item), valueMetadata(item))
                Probe.shared.property(name, raw)
                return raw"""),
    ]:
        inject(graph, before, after)
    inject(sdk / "MobileUseTransport/TreeResponse.swift", "internal func encodeTreeResponse", "package func encodeTreeResponse")
    entry = sdk / "MobileUse/MobileUse.swift"
    inject(entry, "_ = KeyboardObserver.shared", """_ = KeyboardObserver.shared
    _ = Task { @MainActor in
        try await Task.sleep(nanoseconds: 2_000_000_000)
        let registry = NodeRegistry()
        registry.beginSnapshot()
        let tree = try await UIKitUiService().getTree(.init(includeHidden: true), registry: registry)
        let data = try encodeTreeResponse(id: "live", result: tree, nodeCount: registry.observedCount)
        try data.write(to: URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("live.json"))
        try Probe.shared.write()
    }""")


def capture(scratch, device):
    env = dict(os.environ, MOBILEUSE_E2E_DEVICE=device, MOBILEUSE_E2E_RUN_DIR=str(scratch))
    run("node", "--input-type=module", "-e", 'import {install, device} from "./e2e/ios/host.ts";'
        'install(device, "Demo")', cwd=scratch, env=env)
    directory = Path(run("xcrun", "simctl", "get_app_container", device, "io.github.mimichunterz.mobileuse.demo", "data")) / "tmp"
    for name in ["input", "live"]:
        (directory / f"{name}.json").unlink(missing_ok=True)
    run("xcrun", "simctl", "launch", "--terminate-running-process", device,
        "io.github.mimichunterz.mobileuse.demo", "-scenario", "gestures")
    for _ in range(60):
        if (directory / "input.json").exists():
            break
        time.sleep(0.5)
    else:
        raise TimeoutError("Demo did not finish capture. Check the simulator crash report.")
    try:
        sample = json.loads((directory / "input.json").read_bytes())
        live = json.loads((directory / "live.json").read_bytes())
    finally:
        for name in ["input", "live"]:
            (directory / f"{name}.json").unlink(missing_ok=True)
        run("xcrun", "simctl", "terminate", device, "io.github.mimichunterz.mobileuse.demo")
    # Preserve private type identity without retaining process addresses.
    aliases = {}
    for value in sample["values"]:
        for key in ["type", "qualified", "wrappedModifier"]:
            if key not in value:
                continue
            value[key] = re.sub(
                r"unknown context at \$[a-f0-9]+",
                lambda m: aliases.setdefault(m[0], f"unknown context #{len(aliases)}"),
                value[key],
            )
    data = json.dumps(sample, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    if re.search(rb"\$[a-f0-9]{7,}|0x[a-f0-9]{7,}|/Users/|/var/|/Library/", data):
        raise ValueError("Check private addresses and machine paths before export")
    compressed = gzip.compress(data, compresslevel=9, mtime=0)
    offline = json.loads(run(scratch / "replay", input=gzip.decompress(compressed).decode()))
    if json.dumps(offline, sort_keys=True) != json.dumps(live, sort_keys=True):
        raise ValueError(f"Live and replay differ on iOS {sample['version']}. No candidate exported.")
    version = sample["version"]
    target = output / f"gestures-{version}.json.gz"
    target.write_bytes(compressed)
    print(f"Full response matches for iOS {version}: {target}")
    return {key: sample[key] for key in ("version", "build", "framework", "model")} | {
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def fingerprint(scratch):
    sources = [p for folder in ["sdk/ios/Sources", "demos/ios/Sources"] for p in
               (scratch / folder).rglob("*") if p.is_file() and p.suffix in (".swift", ".m", ".h")]
    digest = hashlib.sha256()
    for source in sorted(sources):
        digest.update(str(source.relative_to(scratch)).encode() + b"\0" + source.read_bytes() + b"\0")
    return digest.hexdigest()


if __name__ == "__main__":
    if len(sys.argv) == 1:
        sys.exit("Supply one or more disposable, booted simulator UDIDs")
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        scratch = Path(temp)
        prepare(scratch)
        run("bash", here / "build.sh", scratch)
        origin = {
            "base": run("git", "rev-parse", "HEAD"),
            "captureSourcesSHA256": fingerprint(scratch),
            "toolchain": run("xcodebuild", "-version"),
        }
        metadata = {"samples": [origin | capture(scratch, udid) for udid in sys.argv[1:]]}
        (output / "samples.json").write_text(json.dumps(metadata, indent=2) + "\n")
