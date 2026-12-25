"""在仓库外用 Xcode 按 VERSION 解析 Git 依赖。需要已构建的 CLI 和已启动的模拟器。

MOBILEUSE_IOS_SIMULATOR=<UDID> python3 -B e2e/ios/swiftpm.py [--url <Git 远端>]

App target 无条件链接 MobileUse，只有 Debug 模拟器应包含 SDK 代码。
Xcode 仍会构建空模块。宿主如需调用 SDK API，须使用同样的编译条件。
"""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

from session import mobileuse_cli, wait_app, walk
from startup import HERE, check_binary, output

FIXTURE = HERE / "SwiftPM"


def probe(device, app, bundle, host):
    def sim(*args):
        return output("xcrun", "simctl", *args)

    sim("install", device, app)
    try:
        env = dict(os.environ, SIMCTL_CHILD_PROBE_KEY="SWIFTUI_VIEW_DEBUG",
                   SIMCTL_CHILD_PROBE_EXPECTED="unset" if host == "Release" else "511")
        env.pop("SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG", None)
        launch = subprocess.check_output(["xcrun", "simctl", "launch", device, bundle], env=env, text=True)
        pid = int(launch.split()[-1])
        if host == "Release":
            time.sleep(2)
            os.kill(pid, 0)
            listener = subprocess.run(["lsof", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN"],
                                      capture_output=True)
            assert listener.returncode == 1 and not listener.stderr, listener
            return
        with mobileuse_cli(verify_snapshots=False) as mobileuse:
            wait_app(mobileuse, device, bundle, pid)
            lock = mobileuse("lock", "-d", device)["lockId"]
            try:
                result = mobileuse("tree", "--format", "json", "--lock", lock, "--app", bundle)
                nodes = walk(json.loads(Path(result["snapshotPath"]).read_text())["tree"])
                ids = {(n.get("origin"), n.get("testId")) for n in nodes}
                if host != "SwiftUI":
                    assert ("uikit", "native") in ids, ids
                if host != "UIKit":
                    assert ("swiftui", "declarative") in ids, ids
                print(host, pid, ids, flush=True)
            finally:
                mobileuse("unlock", "--lock", lock)
    finally:
        sim("uninstall", device, bundle)


def verify(root, url, device):
    version = (HERE.parents[1] / "VERSION").read_text().strip()
    bundle = f"org.example.p{uuid.uuid4().hex}"
    project = root / "Host.xcodeproj"
    project.mkdir(exist_ok=True)
    template = (FIXTURE / "project.pbxproj.in").read_text()
    (project / "project.pbxproj").write_text(
        template.replace("@URL@", url).replace("@VERSION@", version).replace("@BUNDLE@", bundle))
    shutil.copyfile(FIXTURE / "Host.swift", root / "Host.swift")
    derived = root / "DD"
    for config, simulator, host in [
        ("Debug", False, "UIKit"),
        ("Release", False, "UIKit"),
        ("Release", True, "UIKit"),
        ("Debug", True, "UIKit"),
        ("Debug", True, "SwiftUI"),
        ("Debug", True, "Mixed"),
    ]:
        sdk = "iphonesimulator" if simulator else "iphoneos"
        platform = "iOS Simulator" if simulator else "iOS"
        linked = config == "Debug" and simulator
        print(config, sdk, host, flush=True)
        log = root / f"{config}-{sdk}-{host}.log"
        with log.open("w") as stream:
            result = subprocess.run([
                "xcodebuild", "-project", project, "-scheme", "Host", "-derivedDataPath", derived,
                "-configuration", config, "-destination", f"generic/platform={platform}",
                "ARCHS=arm64", "CODE_SIGNING_ALLOWED=NO",
                f"HOST_KIND={host.upper()}",
                f"INFOPLIST_KEY_UIApplicationSceneManifest_Generation={'YES' if host == 'SwiftUI' else 'NO'}",
                "build",
            ], cwd=root, stdout=stream, stderr=subprocess.STDOUT)
        if result.returncode:
            print(log.read_text()[-5000:])
            result.check_returncode()
        resolved = project / "project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
        pin, = json.loads(resolved.read_text())["pins"]
        assert pin["kind"] == "remoteSourceControl", pin
        assert pin["identity"] == "mobileuse" and pin["state"]["version"] == version, pin
        print(pin, flush=True)
        variant = f"{config}-{sdk}"
        objects = derived / "Build/Intermediates.noindex/Host.build" / variant / "Host.build/Objects-normal/arm64"
        links = (objects / "Host.LinkFileList").read_text().splitlines()
        assert any(Path(line).name == "MobileUse.o" for line in links), links
        products = derived / "Build/Products" / variant
        if not linked:
            runtime = products / "MobileUseRuntime.o"
            symbols = output("xcrun", "nm", runtime)
            assert "MobileUseBootstrap" not in symbols and "_setenv" not in symbols, symbols
            assert b"SWIFTUI_VIEW_DEBUG" not in runtime.read_bytes()
            assert "_MobileUseSetForeground" not in output("xcrun", "nm", products / "MobileUse.o")
        app = products / "Host.app"
        debug = app / "Host.debug.dylib"
        for binary in [app / "Host", *app.glob("*.dylib")]:
            if not linked:
                # Mach-O debug records may include empty module source paths.
                strings = output("xcrun", "strings", binary)
                assert "MobileUse" not in strings and "eval-worker" not in strings, binary
            check_binary(binary, linked=linked and binary == (debug if debug.exists() else app / "Host"),
                         simulator=simulator)
        assert not list(app.rglob("*MobileUse*")), app
        if simulator:
            subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
            probe(device, app, bundle, host if linked else "Release")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="https://github.com/MimicHunterZ/MobileUse.git")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="mobileuse-swiftpm-", dir="/tmp") as directory:
        verify(Path(directory), args.url, os.environ["MOBILEUSE_IOS_SIMULATOR"])
