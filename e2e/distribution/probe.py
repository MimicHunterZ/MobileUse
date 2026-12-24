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
    env = {k: v for k, v in os.environ.items() if not k.startswith("MUSE_")}
    if flutter_root:
        env["FLUTTER_ROOT"] = str(flutter_root)
    env.update(HOME=str(home), MUSE_HOME=str(home / "daemon"))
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
    exe = work / "node_modules/.bin/muse"
    assert exe.resolve().is_relative_to(work.resolve())

    def muse(*args):
        result = subprocess.run([exe, *args], cwd=work, env=env, text=True, stdout=subprocess.PIPE,
                                timeout=100)
        print(*args, result.returncode, result.stdout.strip(), flush=True)
        result.check_returncode()
        response = json.loads(result.stdout)
        assert response["ok"]
        if args[0] in CHECKS:
            checks[args[0]] = True
        return response["data"]

    try:
        versions = muse("--version")
        assert versions["cli"] == versions["daemon"] == VERSION
        skill = Path(muse("skill", "install")["path"])
        assert skill == home / ".agents/skills/mobileuse"
        for page in "devices apps lock tree find tap locate eval unlock".split():
            assert f"muse {page}" in (skill / f"references/{page}.md").read_text()
        muse.checks = checks
        yield muse
    finally:
        try:
            muse("daemon", "stop")
        finally:
            npm("uninstall", PACKAGE)
            assert not exe.is_symlink() and not (work / "node_modules" / PACKAGE).exists()


def check(muse, device, app, pid, label, kind, callback):
    for _ in range(15):
        apps = muse("apps", "-d", device)["apps"]
        if any(a["appId"] == app and a["pid"] == pid and a["foreground"] for a in apps):
            break
        time.sleep(1)
    else:
        raise AssertionError((app, pid))
    lock = muse("lock", "-d", device)["lockId"]
    target = ["--lock", lock, "--app", f"{app}:{pid}"]
    try:
        for _ in range(12):
            tree = muse("tree", "--format", "json", *target)
            if tree["screen"].get("hasWindowFocus", True) and label in Path(tree["snapshotPath"]).read_text():
                break
            time.sleep(1)
        else:
            raise AssertionError(f"Missing {label}")
        match, = muse("find", label, "--exact", *target)["matches"]
        ref = match["ref"]
        location = muse("locate", ref, *target)["location"]
        assert location["kind"] == kind, location
        if kind == "flutter":
            assert any(c["local"] and c["file"].endswith("/main.dart") for c in location["calls"])
        elif kind == "uiKit":
            assert any(c["sourcePath"].endswith("/Host.swift") for c in location["calls"])
        else:
            assert location["sourcePath"].endswith("/screen.xml")
        runtime = "flutter" if kind == "flutter" else "native"
        assert muse("eval", "--runtime", runtime, "--timeout", "60s", "1 + 2", *target)["value"] == 3
        assert muse("tap", ref, "--timeout", "60s", "--format", "json", *target)["delivery"] == "sent"
        callback()
        muse.checks["callback"] = True
        assert muse("find", "Confirmed", "--exact", *target)["matches"]
    finally:
        muse("unlock", "--lock", lock)
        assert not muse("locks")["locks"]
