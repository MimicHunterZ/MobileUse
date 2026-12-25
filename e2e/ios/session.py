import json
import os
import subprocess
import tempfile
import time
from contextlib import contextmanager

from startup import HERE

CLI = HERE.parents[1] / "packages/cli/dist/bin.mjs"


@contextmanager
def mobileuse_cli(*, verify_snapshots):
    assert not verify_snapshots
    with tempfile.TemporaryDirectory(prefix="mobileuse-ios-", dir="/tmp") as home:
        env = dict(os.environ, MOBILEUSE_HOME=home)
        for key in ("MOBILEUSE_DEVICE", "MOBILEUSE_APP", "MOBILEUSE_LOCK"):
            env.pop(key, None)

        def mobileuse(*args):
            result = subprocess.run(["node", CLI, *args], env=env, stdout=subprocess.PIPE,
                                    text=True, check=True)
            body = json.loads(result.stdout)
            assert body["ok"], body
            return body["data"]

        try:
            yield mobileuse
        finally:
            mobileuse("daemon", "stop")


def wait_app(mobileuse, device, bundle, pid):
    deadline = time.monotonic() + 30
    while True:
        apps = mobileuse("apps", "-d", device)["apps"]
        entries = [app for app in apps if app["appId"] == bundle]
        if entries:
            assert len(entries) == 1, entries
            app = entries[0]
            assert app["pid"] == pid and app["deviceId"] == device, app
            assert app["target"] == f"{device}/{bundle}" and app["platform"] == "ios", app
            if app["foreground"]:
                return app
        if time.monotonic() >= deadline:
            raise AssertionError((device, bundle, pid, apps))
        time.sleep(0.25)


def walk(nodes):
    for node in nodes:
        yield node
        yield from walk(node.get("children", []))
