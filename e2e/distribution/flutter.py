import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlparse

from probe import ROOT, VERSION


def build(root, url, revision, evidence, platform, repo):
    android = platform == "android"
    app = root / ("snapshot_demo" if android else "p5host")
    env = dict(os.environ, PUB_CACHE=str(root / "pub"))
    env["PATH"] = os.pathsep.join(p for p in env["PATH"].split(os.pathsep) if not shutil.which("mobileuse", path=p))
    assert not shutil.which("mobileuse", path=env["PATH"])

    def flutter(*args):
        subprocess.run(["flutter", *args], env=env, cwd=app if app.exists() else root, check=True)

    flutter("--version")
    flutter("create", "--org", "dev.mobileuse" if android else "org.example", "--platforms", platform, "--empty", "--no-pub", app)
    if platform == "android":
        subprocess.run(["bash", ROOT / "scripts/flutter-android-repo.sh", app, repo.resolve(strict=True)], check=True)
        gradle = app / "android/app/build.gradle.kts"
        gradle.write_text(gradle.read_text().replace("minSdk = flutter.minSdkVersion", "minSdk = 24"))
    else:
        pubspec = app / "pubspec.yaml"
        pubspec.write_text(pubspec.read_text().replace("name: p5host", "name: snapshot_demo").replace("\nflutter:\n", "\nflutter:\n  config:\n    enable-swift-package-manager: true\n"))
        # Offline simulator builds default to disabled creation tracking.
        with (app / "ios/Flutter/Debug.xcconfig").open("a") as settings:
            settings.write("\nTRACK_WIDGET_CREATION=true\n")
        project = app / "ios/Runner.xcodeproj/project.pbxproj"
        project.write_text(re.sub(r"IPHONEOS_DEPLOYMENT_TARGET = 1[0-4]\.\d+;", "IPHONEOS_DEPLOYMENT_TARGET = 15.0;",
                                  project.read_text()))
    (app / "lib/main.dart").write_text("""import 'dart:io';
import 'package:flutter/material.dart';

void main() => runApp(MaterialApp(home: Scaffold(body: Center(child: Probe()))));

class Probe extends StatefulWidget {
  @override
  State<Probe> createState() => _ProbeState();
}

class _ProbeState extends State<Probe> {
  String title = 'View fixture';

  @override
  Widget build(BuildContext context) => ElevatedButton(
    onPressed: () {
      File('${Directory.systemTemp.path}/confirmed').writeAsStringSync('Confirmed');
      print('Confirmed');
      setState(() => title = 'Confirmed');
    },
    child: Text(title),
  );
}
""")
    flutter("pub", "add", "--dev", "mobileuse_flutter", f"--git-url={url}",
            f"--git-ref={revision}", "--git-path=sdk/flutter/mobileuse_flutter")
    lock = app / "pubspec.lock"
    config = json.loads((app / ".dart_tool/package_config.json").read_text())
    sdk, = [p for p in config["packages"] if p["name"] == "flutter"]
    flutter_root = Path(unquote(urlparse(sdk["rootUri"]).path)).resolve().parents[1]
    assert (flutter_root / "bin/flutter").is_file()
    plugin, = [p for p in config["packages"] if p["name"] == "mobileuse_flutter"]
    directory = Path(unquote(urlparse(plugin["rootUri"]).path)).resolve()
    checkout = directory.parents[2]
    assert directory == checkout / "sdk/flutter/mobileuse_flutter"
    assert checkout.is_relative_to((root / "pub/git").resolve())
    assert (checkout / "VERSION").read_text().strip() == VERSION
    assert subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip() == revision
    shutil.copy(lock, evidence)
    for mode in (("debug", "release", "debug") if android else ("release", "debug")):
        target = ["apk", "--target-platform=android-arm64"] if android else [
            "ios", "--simulator" if mode == "debug" else "--no-codesign"]
        if mode == "release":
            target.extend(["--analyze-size", f"--code-size-directory={app}/build/release-size"])
        flutter("build", *target, f"--{mode}")
        assert lock.read_bytes() == (evidence / lock.name).read_bytes()
        subprocess.run(["node", "--input-type=module", "-e", """
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parse} from "yaml";
import {checkIos, checkApk} from "./e2e/flutter/release.ts";
const [app,mode,platform,url,ref,version] = process.argv.slice(1);
const dep = parse(readFileSync(app + "/pubspec.lock","utf8")).packages.mobileuse_flutter;
assert.equal(dep.source,"git");
assert.equal(dep.dependency,"direct dev");
assert.equal(dep.version,version);
assert.deepEqual(dep.description,{url,ref,"resolved-ref":ref,path:"sdk/flutter/mobileuse_flutter"});
if (platform === "ios") checkIos(app,mode,"spm");
else checkApk(app,mode,version);
""", app, mode, platform, url, revision, VERSION], cwd=ROOT, check=True,
                       env=dict(os.environ, PUB_CACHE=env["PUB_CACHE"]))
        print("PASS Flutter", platform, mode, revision)
    if android:
        return app / "build/app/outputs/flutter-apk/app-debug.apk", flutter_root
    return app / "build/ios/iphonesimulator/Runner.app", flutter_root
