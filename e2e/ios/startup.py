import os
import plistlib
import re
import select
import shutil
import subprocess
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
BUILD = HERE / ".build"
TARGET = "arm64-apple-ios15.0-simulator"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def build(host, variant, *, check_startup):
    linked = variant == "debug"
    config = "release" if variant == "release" else "debug"
    sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-path")
    swift = output("xcrun", "--find", "swift")
    scratch = BUILD / ("session" if linked and not check_startup else variant)
    if host in ("Pages", "Lifecycle", "Controls", "Geometry", "Occlusion", "Interactions", "Review"):
        scratch = BUILD / host.lower()
    flags = []
    if host == "Performance":
        scratch = BUILD / "performance" / variant
        flags = ["-Xswiftc", "-DMOBILEUSE_PERFORMANCE"]
    env = dict(os.environ, LINK_MOBILEUSE=str(int(linked)), CHECK_STARTUP=str(int(check_startup)))
    subprocess.run([
        swift, "build", "--product", "Host", "-c", config, "--triple", TARGET, "--sdk", sdk, "--scratch-path", scratch,
        "-Xcc", "-isysroot", "-Xcc", sdk, "-Xswiftc", f"-D{host.upper()}", *flags, "-Xlinker", "-dead_strip",
        # /usr/bin/python3 sets a macOS SDKROOT that clang would inherit at link time.
        "-Xswiftc", "-Xclang-linker", "-Xswiftc", f"-isysroot{sdk}",
    ], cwd=HERE, env=env, check=True)
    app = scratch / f"{host}.app"
    app.mkdir(exist_ok=True)
    executable = app / "Host"
    shutil.copy2(scratch / config / "Host", executable)
    bundle = f"io.github.mimichunterz.mobileuse.{host.lower()}"
    info = dict(CFBundleIdentifier=bundle, CFBundleExecutable="Host", CFBundleName=host,
                CFBundlePackageType="APPL", CFBundleVersion="1", CFBundleShortVersionString="1.0",
                MinimumOSVersion="15.0", UILaunchScreen={})
    if host in ("SwiftUI", "Performance"):
        info["UIApplicationSceneManifest"] = {"UIApplicationSupportsMultipleScenes": False}
    if host in ("Pages", "Geometry", "Occlusion", "Interactions", "Review"):
        info["UIDeviceFamily"] = [1, 2]
        info["UISupportedInterfaceOrientations"] = [
            f"UIInterfaceOrientation{direction}" for direction in
            ("Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight")
        ]
        info["UIApplicationSceneManifest"] = {"UIApplicationSupportsMultipleScenes": host == "Pages"}
    (app / "Info.plist").write_bytes(plistlib.dumps(info))
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    build_info = output("xcrun", "vtool", "-show-build", executable)
    assert "platform IOSSIMULATOR" in build_info and "minos 15.0" in build_info, build_info
    symbols = output("xcrun", "nm", executable)
    if not check_startup:
        assert "checkStartup" not in symbols and "recordedRoots" not in symbols
    if linked:
        assert "+[MobileUseBootstrap load]" in symbols
    else:
        assert "MobileUse" not in symbols
        assert b"SWIFTUI_VIEW_DEBUG" not in executable.read_bytes()
        libraries = output("xcrun", "otool", "-L", executable).splitlines()[1:]
        assert all("MobileUse" not in line for line in libraries)
    return app, bundle


def launch(device, bundle, host, override):
    env = os.environ.copy()
    key = "SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG"
    env.pop(key, None)
    if override is not None:
        env[key] = override
    with subprocess.Popen(["xcrun", "simctl", "launch", "--terminate-running-process", "--console",
                           device, bundle], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        try:
            deadline = time.monotonic() + 30
            data = b""
            while select.select([proc.stdout], [], [], max(0, deadline - time.monotonic()))[0]:
                chunk = os.read(proc.stdout.fileno(), 4096)
                if not chunk:
                    break
                data += chunk
                if match := re.search(rb"startup mask=(\S+) roots=(\d+)\n", data):
                    mask, roots = match.groups()
                    print(host, device, match.group().decode().strip(), flush=True)
                    assert mask.decode() == (override or "63")
                    assert (int(roots) > 0) == (host != "UIKit" and override != "0")
                    return
            raise RuntimeError(data.decode(errors="replace"))
        finally:
            subprocess.run(["xcrun", "simctl", "terminate", device, bundle], check=False)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    for host in ("UIKit", "SwiftUI", "Mixed"):
        build(host, "control", check_startup=False)
        build(host, "release", check_startup=False)
        app, bundle = build(host, "debug", check_startup=True)
        subprocess.run(["xcrun", "simctl", "install", device, app], check=True)
        launch(device, bundle, host, None)
        if host == "SwiftUI":
            launch(device, bundle, host, "0")


if __name__ == "__main__":
    main()
