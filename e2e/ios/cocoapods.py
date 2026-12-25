"""MOBILEUSE_IOS_SIMULATOR=<UDID> python3 -B e2e/ios/cocoapods.py <Git URL> <full SHA> [--frameworks]"""

import argparse
import os
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from startup import HERE, check_binary
from swiftpm import probe


def install(root, url, commit, bundle, frameworks):
    shutil.copyfile(HERE / "CocoaPods/Podfile", root / "Podfile")
    shutil.copyfile(HERE / "SwiftPM/Host.swift", root / "Host.swift")
    env = dict(os.environ, HOST_BUNDLE=bundle, SDK_URL=url, SDK_COMMIT=commit,
               FRAMEWORKS=str(int(frameworks)), CP_CACHE_DIR=str(root / "cache"),
               COCOAPODS_DISABLE_STATS="true")
    subprocess.run(["pod", "install"], cwd=root, env=env, check=True)
    lock = (root / "Podfile.lock").read_text().split("CHECKOUT OPTIONS:")[1]
    assert f":commit: {commit}" in lock, lock
    tools = root / "Pods/MobileUse/sdk/ios/locate"
    for path in ("prepare.py", "Package.swift", "Sources/MarkViews/main.swift"):
        assert (tools / path).is_file(), path


def verify(root, url, commit, device, frameworks):
    bundle = f"org.example.p{uuid.uuid4().hex}"
    install(root, url, commit, bundle, frameworks)
    for config, simulator in [("Debug", True), ("Release", True), ("Debug", False)]:
        platform = "iOS Simulator" if simulator else "iOS"
        sdk = "iphonesimulator" if simulator else "iphoneos"
        print(config, sdk, flush=True)
        subprocess.run([
            "xcodebuild", "-quiet", "-workspace", "Host.xcworkspace", "-scheme", "Host",
            "-configuration", config, "-derivedDataPath", "DD", "-destination",
            f"generic/platform={platform}", "ARCHS=arm64", "CODE_SIGNING_ALLOWED=NO", "build",
        ], cwd=root, check=True)
        app = root / f"DD/Build/Products/{config}-{sdk}/Host.app"
        check_app(app, config, simulator, device, bundle, frameworks)


def check_app(app, config, simulator, device, bundle, frameworks):
    debug = config == "Debug"
    linked = debug and simulator
    framework = app / "Frameworks/MobileUse.framework/MobileUse"
    assert framework.exists() == (frameworks and debug), app
    main = app / "Host.debug.dylib"
    if not main.exists():
        main = app / "Host"
    # CocoaPods generates PodsDummy_MobileUse even for the empty device module.
    binaries = [app / "Host", *app.glob("*.dylib")]
    if framework.exists():
        binaries.append(framework)
    for binary in binaries:
        active = linked and binary == (framework if frameworks else main)
        if not debug or (simulator and not frameworks):
            check_binary(binary, linked=active, simulator=simulator)
        data = binary.read_bytes()
        for marker in (b"MobileUseBootstrap", b"MobileUseSetForeground", b"SWIFTUI_VIEW_DEBUG",
                       b"MOBILEUSE_RECORD_CREATION", b"mobileUseInterfaceBuilderSource"):
            assert (marker in data) == active, (binary, marker)
    if simulator:
        subprocess.run(["codesign", "--deep", "--force", "--sign", "-", app], check=True)
        probe(device, app, bundle, "Mixed" if linked else "Release")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("commit")
    parser.add_argument("--frameworks", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="mobileuse-pods-", dir="/tmp") as directory:
        verify(Path(directory), args.url, args.commit, os.environ["MOBILEUSE_IOS_SIMULATOR"], args.frameworks)
