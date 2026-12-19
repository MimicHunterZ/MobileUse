import json
import os
import subprocess
import tempfile
import time
from contextlib import contextmanager

from startup import HERE

CLI = HERE.parents[1] / "packages/cli/dist/bin.mjs"


@contextmanager
def muse_cli(*, verify_snapshots):
    assert not verify_snapshots
    with tempfile.TemporaryDirectory(prefix="muse-ios-", dir="/tmp") as home:
        env = dict(os.environ, MUSE_HOME=home)
        for key in ("MUSE_DEVICE", "MUSE_APP", "MUSE_LOCK"):
            env.pop(key, None)

        def muse(*args):
            result = subprocess.run(["node", CLI, *args], env=env, stdout=subprocess.PIPE,
                                    text=True, check=True)
            body = json.loads(result.stdout)
            assert body["ok"], body
            return body["data"]

        try:
            yield muse
        finally:
            muse("daemon", "stop")


def wait_app(muse, device, bundle, pid):
    deadline = time.monotonic() + 30
    while True:
        apps = muse("apps", "-d", device)["apps"]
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
