import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from probe import ROOT, check


def build(root, url, revision, evidence, *, pods=False):
    sys.path.insert(0, str(ROOT / "e2e/ios"))
    from startup import check_binary

    fixture = ROOT / "e2e/ios/SwiftPM"
    if pods:
        from cocoapods import install
        install(root, url, revision, "org.example.p5native", frameworks=False)
        target = ["-workspace", root / "Host.xcworkspace"]
        lock = root / "Podfile.lock"
    else:
        project = root / "Host.xcodeproj"
        project.mkdir()
        template = (fixture / "project.pbxproj.in").read_text()
        (project / "project.pbxproj").write_text(
            template.replace("@URL@", url).replace("@BUNDLE@", "org.example.p5native")
            .replace('kind = exactVersion; version = "@VERSION@"', f'kind = revision; revision = "{revision}"'))
        target = ["-project", project]
        lock = project / "project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
    source = (fixture / "Host.swift").read_text()
    (root / "Host.swift").write_text(source.replace("root.view.addSubview(button)", """
        button.addAction(UIAction { _ in
            button.setTitle("Confirmed", for: .normal)
            try! "Confirmed".write(to: FileManager.default.temporaryDirectory.appendingPathComponent("confirmed"),
                                  atomically: true, encoding: .utf8)
        }, for: .touchUpInside)
        root.view.addSubview(button)"""))
    build = root / "DD"
    for mode in ("Release", "Debug"):
        subprocess.run(["xcodebuild", "-jobs", "2", *target, "-scheme", "Host",
                        "-derivedDataPath", build, "-configuration", mode, "-destination",
                        "generic/platform=iOS Simulator", "ARCHS=arm64", "CODE_SIGNING_ALLOWED=NO",
                        "HOST_KIND=UIKIT", "build"], cwd=root, check=True,
                       env=dict(os.environ, PATH="/usr/bin:/bin:/usr/sbin:/sbin"))
        if not pods:
            pin, = json.loads(lock.read_text())["pins"]
            assert pin["state"]["revision"] == revision and pin["kind"] == "remoteSourceControl"
            checkout, = (build / "SourcePackages/checkouts").iterdir()
            assert subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip() == revision
        shutil.copy(lock, evidence)
        app = build / "Build/Products" / f"{mode}-iphonesimulator/Host.app"
        for binary in (app / "Host", *app.glob("*.dylib")):
            debug = app / "Host.debug.dylib"
            check_binary(binary, linked=mode == "Debug" and binary == (debug if debug.exists() else app / "Host"))
        subprocess.run(["codesign", "--force", "--sign", "-", app], check=True)
    return app


def run(mobileuse, device, product, flutter):
    def sim(*args):
        return subprocess.check_output(["xcrun", "simctl", *args], text=True).strip()

    app = subprocess.check_output(["plutil", "-extract", "CFBundleIdentifier", "raw",
                                   product / "Info.plist"], text=True).strip()
    assert app in ("org.example.p5native", "org.example.p5host")
    assert app not in sim("listapps", device)
    sim("install", device, product)
    try:
        env = dict(os.environ, SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION="1")
        pid = int(subprocess.check_output(["xcrun", "simctl", "launch", device, app],
                                          env=env, text=True).split()[-1])

        def callback():
            path = Path(sim("get_app_container", device, app, "data")) / "tmp/confirmed"
            print(path, path.read_text())
            assert path.read_text() == "Confirmed"

        check(mobileuse, device, app, pid, "View fixture" if flutter else "UIKit",
              "flutter" if flutter else "uiKit", callback)
    finally:
        sim("uninstall", device, app)
        assert app not in sim("listapps", device)
