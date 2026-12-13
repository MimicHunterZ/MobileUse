import errno
import json
import os
import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager

from startup import HERE, build, output

CLI = HERE.parents[1] / "packages/cli/dist/bin.mjs"


@contextmanager
def muse_cli():
    with tempfile.TemporaryDirectory(prefix="muse-ios-", dir="/tmp") as home:
        env = dict(os.environ, MUSE_HOME=home)
        for key in ("MUSE_DEVICE", "MUSE_APP", "MUSE_LOCK"):
            env.pop(key, None)

        def muse(*args, exit_code=0):
            result = subprocess.run(["node", CLI, *args], env=env, stdout=subprocess.PIPE, text=True)
            assert result.returncode == exit_code, (args, result.returncode, result.stdout)
            body = json.loads(result.stdout)
            assert body["ok"] == (exit_code == 0), body
            return body["data"] if body["ok"] else body["error"]

        try:
            yield muse
        finally:
            muse("daemon", "stop")


@contextmanager
def running_app(device, host):
    app, bundle = build(host, "debug", check_startup=False)
    output("xcrun", "simctl", "install", device, app)
    launch = output("xcrun", "simctl", "launch", "--terminate-running-process", device, bundle)
    try:
        app_id, pid = launch.rsplit(": ", 1)
        assert app_id == bundle, launch
        yield bundle, int(pid)
    finally:
        output("xcrun", "simctl", "terminate", device, bundle)


def wait_app(muse, device, bundle, pid):
    deadline = time.monotonic() + 30
    while True:
        apps = muse("apps", "-d", device)["apps"]
        entries = [app for app in apps if app["appId"] == bundle]
        if pid is None and not entries:
            return
        if pid is not None and entries:
            assert len(entries) == 1, entries
            app = entries[0]
            assert app["pid"] == pid and app["deviceId"] == device, app
            assert app["target"] == f"{device}/{bundle}" and app["platform"] == "ios", app
            return app
        if time.monotonic() >= deadline:
            raise AssertionError((device, bundle, pid, apps))
        time.sleep(0.25)


def verify_session(muse, device, host):
    with running_app(device, host) as (bundle, pid):
        app = wait_app(muse, device, bundle, pid)
        print("apps", app, flush=True)
        assert app["modules"] == [], app
        assert wait_app(muse, device, bundle, pid) == app
        lock = muse("lock", "-d", device)["lockId"]
        try:
            error = muse("tree", "--format", "json", "--app", bundle, "--lock", lock, exit_code=6)
            assert error["code"] == "UNSUPPORTED", error
        finally:
            muse("unlock", "--lock", lock)

        if host == "UIKit":
            before = muse("daemon", "status")
            # Waiting past the first ping and its timeout without triggering app discovery.
            time.sleep(16)
            after = muse("daemon", "status")
            assert before["pid"] == after["pid"] and before["apps"] == after["apps"] > 0, (before, after)
            print("heartbeat", after, flush=True)
    wait_app(muse, device, bundle, None)
    print("disconnected", bundle, pid, flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse:
        devices = muse("devices")["devices"]
        assert any(d["id"] == device and d["platform"] == "ios" for d in devices), devices
        verify_session(muse, device, "UIKit")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            # Reserve the first port without accepting a connection from mused.
            try:
                occupied.bind(("127.0.0.1", 27100))
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
            verify_session(muse, device, "SwiftUI")


if __name__ == "__main__":
    main()
