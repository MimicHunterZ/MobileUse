import os
import plistlib
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
BUILD = HERE / ".build"
TARGET = "arm64-apple-ios15.0-simulator"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def build(host, variant, *, check_startup):
    assert not check_startup
    linked = variant == "debug"
    config = "release" if variant == "release" else "debug"
    sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-path")
    swift = output("xcrun", "--find", "swift")
    scratch = BUILD / ("session" if linked else variant)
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
    ], cwd=HERE.parents[1] / "demos/ios", env=env, check=True)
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
    (app / "Info.plist").write_bytes(plistlib.dumps(info))
    subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    build_info = output("xcrun", "vtool", "-show-build", executable)
    assert "platform IOSSIMULATOR" in build_info and "minos 15.0" in build_info, build_info
    symbols = output("xcrun", "nm", executable)
    assert "checkStartup" not in symbols and "recordedRoots" not in symbols
    if linked:
        assert "+[MobileUseBootstrap load]" in symbols
    else:
        assert "MobileUse" not in symbols
        assert b"SWIFTUI_VIEW_DEBUG" not in executable.read_bytes()
        libraries = output("xcrun", "otool", "-L", executable).splitlines()[1:]
        assert all("MobileUse" not in line for line in libraries)
    return app, bundle
