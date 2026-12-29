"""One-off probe. Run from the repository root with disposable, booted simulator UDIDs."""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

here = Path(__file__).resolve().parent
output = Path("artifacts/snapshot-replay").resolve()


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
    for name in ["Observation.swift", "Scenario.swift", "Probe.swift"]:
        shutil.copy(here / name, ui)
    package = scratch / "Package.swift"
    package.write_text(package.read_text().split("        .testTarget(")[0] + "    ]\n)\n")
    # Reject virtual accessibility elements before applying SDK policies.
    inject(ui / "AccessibilityElements.swift", "let key = ObjectIdentifier(object)",
           'Probe.shared.rejectVirtualElement()\n            let key = ObjectIdentifier(object)')
    inject(ui / "UIKitSnapshot.swift", "let first = windows[0]", "Probe.shared.windows(windows)\n        let first = windows[0]")
    inject(ui / "SwiftUIRuntime.swift",
           "throws -> SwiftUIAttributeGraph {\n        try SwiftUIAttributeGraph.shared.get()",
           "throws -> ObservedGraph {\n        ObservedGraph(base: try SwiftUIAttributeGraph.shared.get())")
    inject(ui / "SwiftUIRuntime.swift", "return graph.isAlive(weakAttribute)",
           "return Probe.shared.lifetime(weakAttribute, graph.isAlive(weakAttribute))")
    inject(ui / "UIKitRuntime.swift", "view.hitTest(local, with: nil)",
           "Probe.shared.hitTest(view, point, local, view.hitTest(local, with: nil))")
    inject(sdk / "MobileUseTransport/TreeResponse.swift", "internal func encodeTreeResponse", "package func encodeTreeResponse")
    entry = sdk / "MobileUse/MobileUse.swift"
    inject(entry, "_ = KeyboardObserver.shared", """_ = KeyboardObserver.shared
    _ = Task { @MainActor in
        try await Task.sleep(nanoseconds: 2_000_000_000)
        try await Probe.shared.capture { tree, count in
            try encodeTreeResponse(id: "live", result: tree, nodeCount: count)
        }
    }""")


def remove_addresses(frames, live):
    # The same anonymous context can appear in a reflected type name and
    # in a mangled UIKit class name. Preserve its identity across all frames.
    aliases = {}

    def alias(address):
        return aliases.setdefault(address, f"#{len(aliases)}")

    def mangled(match):
        length = int(match[1])
        address, suffix = match[2][:length], match[2][length:]
        if not re.fullmatch(r"\$[a-f0-9]+", address) or len(address) != length:
            raise ValueError("Unexpected Swift private context")
        token = alias(address)
        return f"P{len(token)}{token}{suffix}"

    def sanitize(value):
        if isinstance(value, list):
            for child in value:
                sanitize(child)
        elif isinstance(value, dict):
            for key, child in value.items():
                if key in ("type", "qualified", "wrappedModifier", "className") and isinstance(child, str):
                    text = re.sub(r"unknown context at (\$[a-f0-9]+)",
                                  lambda m: f"unknown context {alias(m[1])}", child)
                    value[key] = re.sub(r"P(\d+)(\$[a-f0-9]+)", mangled, text)
                else:
                    sanitize(child)

    sanitize(frames)
    sanitize(live)


def capture(scratch, device, scenario):
    env = dict(os.environ, MOBILEUSE_E2E_DEVICE=device, MOBILEUSE_E2E_RUN_DIR=str(scratch))
    run("node", "--input-type=module", "-e", 'import {install, device} from "./e2e/ios/host.ts";'
        'install(device, "Demo")', cwd=scratch, env=env)
    directory = Path(run("xcrun", "simctl", "get_app_container", device, "io.github.mimichunterz.mobileuse.demo", "data")) / "tmp"
    for name in ["input", "live"]:
        (directory / f"{name}.jsonl").unlink(missing_ok=True)
    run("xcrun", "simctl", "launch", "--terminate-running-process", device,
        "io.github.mimichunterz.mobileuse.demo", "-scenario", scenario)
    try:
        for _ in range(60):
            if (directory / "input.jsonl").exists():
                break
            time.sleep(0.5)
        else:
            raise TimeoutError("Demo did not finish capture. Check the simulator crash report.")
        frames = [json.loads(line) for line in (directory / "input.jsonl").read_bytes().splitlines()]
        live = [json.loads(line) for line in (directory / "live.jsonl").read_bytes().splitlines()]
    finally:
        for name in ["input", "live"]:
            (directory / f"{name}.jsonl").unlink(missing_ok=True)
        run("xcrun", "simctl", "terminate", device, "io.github.mimichunterz.mobileuse.demo")
    if any(frame["scenario"] != scenario for frame in frames):
        raise ValueError("Demo captured a different scenario")
    remove_addresses(frames, live)
    data = b"\n".join(json.dumps(frame, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
                      for frame in frames)
    if re.search(rb"\$[a-f0-9]{7,}|0x[a-f0-9]{7,}|/Users/|/var/|/Library/", data):
        raise ValueError("Check private addresses and machine paths before export")
    compressed = gzip.compress(data, compresslevel=9, mtime=0)
    offline = [json.loads(line) for line in run(scratch / "replay", input=gzip.decompress(compressed).decode()).splitlines()]
    sample = frames[0]
    if json.dumps(offline, sort_keys=True) != json.dumps(live, sort_keys=True):
        raise ValueError(f"Live and replay differ on iOS {sample['version']}. No candidate exported.")
    version = sample["version"]
    extension = "json" if len(frames) == 1 else "jsonl"
    target = output / f"{scenario}-{version}.{extension}.gz"
    target.write_bytes(compressed)
    print(f"{scenario}: {len(frames)} full responses match for iOS {version}: {target}")
    return {key: sample[key] for key in ("scenario", "version", "build", "framework", "model")} | {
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=["gestures", "swiftui", "layout"])
    parser.add_argument("devices", nargs="+", metavar="UDID")
    args = parser.parse_args()
    output /= args.scenario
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
        metadata = {"samples": [origin | capture(scratch, udid, args.scenario) for udid in args.devices]}
        (output / "samples.json").write_text(json.dumps(metadata, indent=2) + "\n")
