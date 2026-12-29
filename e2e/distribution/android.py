import os
import shutil
import subprocess
import sys
import time

from probe import check


def build(root, source, repo, version, evidence):
    host = root / "maven-test"
    sys.path.insert(0, str(source / "central"))
    from check_xml_locate import inspect as inspect_xml

    shutil.copytree(source / "maven-test", host, ignore=shutil.ignore_patterns("build", ".gradle", ".kotlin"))
    shutil.copytree(repo, root / "maven")
    main = host / "view/src/main/java/fixture/MainActivity.java"
    main.write_text(main.read_text().replace("setContentView(R.layout.screen);", """
        android.widget.TextView button = (android.widget.TextView)
            getLayoutInflater().inflate(R.layout.screen, null);
        button.setOnClickListener(v -> {
            button.setText("Confirmed");
            android.util.Log.i("DistributionProbe", "Confirmed");
        });
        setContentView(button);"""))
    with (host / "view/build.gradle").open("a") as f:
        f.write("""
android.buildTypes.release.signingConfig = android.signingConfigs.debug
dependencyLocking { lockAllConfigurations() }
tasks.named("checkGraphs") {
    doLast {
        configurations.debugRuntimeClasspath.resolvedConfiguration.resolvedArtifacts.each {
            if (it.moduleVersion.id.group == 'io.github.mimichunterz') {
                def file = it.file
                def artifact = new File(repository, "io/github/mimichunterz/${it.name}/$sdkVersion/${file.name}")
                assert file.bytes == artifact.bytes
                println "Verified Maven artifact $artifact"
            }
        }
    }
}
""")
    env = dict(os.environ, PATH="/usr/bin:/bin:/usr/sbin:/sbin")
    assert not shutil.which("mobileuse", path=env["PATH"])
    subprocess.run([source / "gradlew", "--offline", "--max-workers=3", "--write-locks",
                    f"-Prepository={root / 'maven'}", f"-PsdkVersion={version}",
                    ":view:checkGraphs", ":view:assembleDebug", ":view:assembleRelease"],
                   cwd=host, env=env, check=True)
    for mode in ("debug", "release"):
        inspect_xml(host / "view", mode)
    shutil.copy(host / "view/gradle.lockfile", evidence)
    return host / "view/build/outputs/apk"


def run(mobileuse, device, apk, flutter=False):
    def adb(*args):
        return subprocess.check_output(["adb", "-s", device, *args], text=True, timeout=180).strip()

    if not flutter:
        mobileuse("setup", "android")
    assert device.startswith("emulator-")
    app = "dev.mobileuse.snapshot_demo" if flutter else "fixture.viewhost"
    assert f"package:{app}" not in adb("shell", "pm", "list", "packages").splitlines()
    activity = app + ("/.MainActivity" if flutter else "/fixture.MainActivity")
    modes = ["debug"] if flutter else ["debug", "release", "debug"]
    try:
        for i, mode in enumerate(modes):
            path = apk if flutter else apk / mode / f"view-{mode}.apk"
            print(mode, adb("install", "-r", str(path)))
            print(adb("shell", "am", "start", "-W", "-n", activity))
            time.sleep(2)
            pid = int(adb("shell", "pidof", app))
            if mode == "release":
                assert f"@mobileuse_{pid}" not in adb("shell", "cat", "/proc/net/unix").split()
                assert all(a["appId"] != app for a in mobileuse("apps", "-d", device)["apps"])
            elif i == 0:
                def callback():
                    logs = adb("logcat", "-d", f"--pid={pid}", "-s", "flutter:I" if flutter else "DistributionProbe:I")
                    print(logs)
                    assert "Confirmed" in logs
                check(mobileuse, device, app, pid, "View fixture", "flutter" if flutter else "xmlSource", callback)
            else:
                assert any(a["pid"] == pid and a["appId"] == app for a in mobileuse("apps", "-d", device)["apps"])
    finally:
        if f"package:{app}" in adb("shell", "pm", "list", "packages").splitlines():
            print(adb("uninstall", app))
        assert f"package:{app}" not in adb("shell", "pm", "list", "packages").splitlines()
