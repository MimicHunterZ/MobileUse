"""Run with python3 -B. Only use disposable, dedicated emulators and simulators."""
import base64
import hashlib
import json
import os
import shutil
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path

from evidence import CHECKS

ROOT = Path(__file__).resolve().parents[2]
VERSION = (ROOT / "VERSION").read_text().strip()
PACKAGE = "@mimichunterz/mobileuse"


@contextmanager
def installed(work, evidence, tarball, checks, flutter_root=None):
    tgz = tarball.resolve()
    print(tgz, hashlib.sha256(tgz.read_bytes()).hexdigest())
    home = work / "home"
    home.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith("MOBILEUSE_")}
    if flutter_root:
        env["FLUTTER_ROOT"] = str(flutter_root)
    # Keep npm and the daemon isolated, while allowing setup to copy verified JARs.
    env.setdefault("GRADLE_USER_HOME", str(Path.home() / ".gradle"))
    env.update(HOME=str(home), MOBILEUSE_HOME=str(home / "daemon"))
    (work / "package.json").write_text('{"private":true}')

    def npm(*args):
        subprocess.run(["npm", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", *args],
                       cwd=work, env=env, check=True)

    npm("install", tgz)
    lock = work / "package-lock.json"
    shutil.copy(lock, evidence)
    packages = json.loads(lock.read_text())["packages"]
    assert set(packages) == {"", "node_modules/" + PACKAGE}
    integrity = base64.b64encode(hashlib.sha512(tgz.read_bytes()).digest()).decode()
    assert packages["node_modules/" + PACKAGE]["integrity"] == "sha512-" + integrity
    exe = work / "node_modules/.bin/mobileuse"
    assert exe.resolve().is_relative_to(work.resolve())

    def mobileuse(*args):
        result = subprocess.run([exe, *args], cwd=work, env=env, text=True, stdout=subprocess.PIPE,
                                timeout=1800 if args[:2] == ("setup", "android") else 100)
        print(*args, result.returncode, result.stdout.strip(), flush=True)
        result.check_returncode()
        response = json.loads(result.stdout)
        assert response["ok"]
        if args[0] in CHECKS:
            checks[args[0]] = True
        return response["data"]

    try:
        versions = mobileuse("--version")
        assert versions["cli"] == versions["daemon"] == VERSION
        skill = Path(mobileuse("skill", "install")["path"])
        assert skill == home / ".agents/skills/mobileuse"
        for page in "devices apps lock tree find tap locate eval unlock".split():
            assert f"mobileuse {page}" in (skill / f"references/{page}.md").read_text()
        mobileuse.checks = checks
        yield mobileuse
    finally:
        try:
            mobileuse("daemon", "stop")
        finally:
            npm("uninstall", PACKAGE)
            assert not exe.is_symlink() and not (work / "node_modules" / PACKAGE).exists()


def check(mobileuse, device, app, pid, label, kind, callback):
    for _ in range(15):
        apps = mobileuse("apps", "-d", device)["apps"]
        if any(a["appId"] == app and a["pid"] == pid and a["foreground"] for a in apps):
            break
        time.sleep(1)
    else:
        raise AssertionError((app, pid))
    lock = mobileuse("lock", "-d", device)["lockId"]
    target = ["--lock", lock, "--app", f"{app}:{pid}"]
    try:
        for _ in range(12):
            tree = mobileuse("tree", "--format", "json", *target)
            if tree["screen"].get("hasWindowFocus", True) and label in Path(tree["snapshotPath"]).read_text():
                break
            time.sleep(1)
        else:
            raise AssertionError(f"Missing {label}")
        match, = mobileuse("find", label, "--exact", *target)["matches"]
        ref = match["ref"]
        location = mobileuse("locate", ref, *target)["location"]
        assert location["kind"] == kind, location
        if kind == "flutter":
            assert any(c["local"] and c["file"].endswith("/main.dart") for c in location["calls"])
        elif kind == "uiKit":
            assert any(c["sourcePath"].endswith("/Host.swift") for c in location["calls"])
        else:
            assert location["sourcePath"].endswith("/screen.xml")
        runtime = "flutter" if kind == "flutter" else "native"
        assert mobileuse("eval", "--runtime", runtime, "--timeout", "60s", "1 + 2", *target)["value"] == 3
        assert mobileuse("tap", ref, "--timeout", "60s", "--format", "json", *target)["delivery"] == "sent"
        callback()
        mobileuse.checks["callback"] = True
        assert mobileuse("find", "Confirmed", "--exact", *target)["matches"]
    finally:
        mobileuse("unlock", "--lock", lock)
        assert not mobileuse("locks")["locks"]
