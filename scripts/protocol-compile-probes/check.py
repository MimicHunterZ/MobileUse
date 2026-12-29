"""Compile the same consumer with and without its marked illegal calls.

Each marked line must produce its own expected compiler diagnostic. A missing
SDK, an unrelated build failure, or another rejected line cannot satisfy it.
"""
import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
FLUTTER = ROOT / "sdk/flutter/mobileuse_flutter"


def run(command, cwd=ROOT):
    return subprocess.run(command, cwd=cwd, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, check=False)


def check(platform, directory, filename, command, error_code):
    source = directory / filename
    template = (HERE / (filename + ".case")).read_text().splitlines()
    expected = {i: line.split("// error: ", 1)[1] for i, line in enumerate(template, 1)
                if "// error: " in line}
    if not expected:
        sys.exit("no negative cases in " + filename)
    for negative in (False, True):
        source.write_text("\n".join(line.split("// error: ")[0].rstrip()
                                    if negative or i not in expected else ""
                                    for i, line in enumerate(template, 1)) + "\n")
        result = run(command(source))
        wanted = error_code if negative else 0
        print(f"{platform} {'negative' if negative else 'positive'}: exit {result.returncode}", flush=True)
        if result.returncode != wanted:
            sys.exit(f"{result.stdout}\nExpected exit {wanted}, got {result.returncode}")
        if negative:
            verify_diagnostics(platform, source, expected, result.stdout)


def verify_diagnostics(platform, source, expected, output):
    if platform == "dart":
        pattern = r"^ERROR\|[^|]+\|(?P<reason>[^|]+)\|" + re.escape(str(source)) + r"\|(?P<line>\d+)\|"
    elif platform == "kotlin":
        pattern = r"^e: " + re.escape(source.as_uri()) + r":(?P<line>\d+):\d+ (?P<reason>.*)$"
    else:
        pattern = "^" + re.escape(str(source)) + r":(?P<line>\d+):\d+: error: (?P<reason>.*)$"
    diagnostics = [(int(m["line"]), m["reason"]) for m in re.finditer(pattern, output, re.MULTILINE)]
    for line, reason in expected.items():
        actual = next((text for i, text in diagnostics if i == line and re.search(reason, text)), None)
        if actual is None:
            sys.exit(f"{output}\nMissing {source.name}:{line} diagnostic /{reason}/")
        print(f"  {source.name}:{line}: {actual}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=("kotlin", "swift", "dart"))
    args = parser.parse_args()
    if args.platform == "kotlin":
        android = ROOT / "sdk/android"
        engine = os.environ["FLUTTER_ENGINE_VERSION"]
        def command(src):
            return [android / "gradlew", "-p", android, "--console=plain",
                    f"-PflutterEngineVersion={engine}", f"-PprotocolProbeDir={src.parent}",
                    ":mobileuse-flutter:compileDebugUnitTestKotlin"]
        parent, filename, code = android / "mobileuse-flutter/build", "Probe.kt", 1
    elif args.platform == "swift":
        # The preceding swift test builds the real modules, including MobileUseRuntime's module map.
        build = Path(subprocess.check_output(["swift", "build", "--show-bin-path"], cwd=ROOT, text=True).strip())
        # Swift Build emits product modules alongside the libraries, whereas
        # SwiftPM's native build puts them under Modules and Target.build.
        if (build / "MobileUseProtocol.swiftmodule").is_dir():
            runtime = build.parents[1] / "Intermediates.noindex/GeneratedModuleMaps/MobileUseRuntime.modulemap"
            imports = ["-I", build, "-Xcc", f"-fmodule-map-file={runtime}"]
        else:
            imports = ["-I", build / "Modules", "-I", build / "MobileUseRuntime.build"]
        bridge = FLUTTER / "ios/mobileuse_flutter/Sources/mobileuse_flutter"
        def command(src):
            return ["swiftc", "-typecheck", "-DDEBUG", "-swift-version", "6", "-package-name", "MobileUse",
                    *imports,
                    bridge / "GeneratedFlutterBridge.swift", bridge / "FlutterEvalBridge.swift", src]
        parent, filename, code = build, "Probe.swift", 1
    else:
        def command(src):
            return ["dart", "analyze", "--format=machine", src]
        # Keep resolution in the actual Flutter package (no copied pubspec or SDK).
        parent, filename, code = FLUTTER, "probe.dart", 3
    parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="protocol_probe_", dir=parent) as directory:
        check(args.platform, Path(directory), filename, command, code)


if __name__ == "__main__":
    main()
