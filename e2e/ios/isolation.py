import json
import os
import plistlib
import shutil
import signal
import tempfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from pathlib import Path

from session import muse_cli, wait_app, walk
from startup import build, output

ANDROID_APP = "io.github.mimichunterz.mobileuse.demo"


def product(host):
    if "MUSE_IOS_APPS" not in os.environ:
        return build(host, "debug", check_startup=False)
    app = Path(os.environ["MUSE_IOS_APPS"]) / f"{host}.app"
    return app, plistlib.loads((app / "Info.plist").read_bytes())["CFBundleIdentifier"]


@contextmanager
def launch(device, product):
    app, bundle = product
    output("xcrun", "simctl", "install", device, app)
    result = output("xcrun", "simctl", "launch", "--terminate-running-process", device, bundle)
    try:
        app_id, pid = result.rsplit(": ", 1)
        assert app_id == bundle, result
        yield int(pid)
    finally:
        output("xcrun", "simctl", "terminate", device, bundle)


@contextmanager
def lock(muse, device):
    acquired = muse("lock", "-d", device)
    assert acquired["deviceId"] == device, acquired
    try:
        yield acquired["lockId"]
    finally:
        released = muse("unlock", "--lock", acquired["lockId"])
        assert released["released"] and released["deviceId"] == device, released


def verify_without_adb(device, bundle, pid):
    with tempfile.TemporaryDirectory() as tools:
        Path(tools, "node").symlink_to(shutil.which("node"))
        previous = os.environ["PATH"]
        try:
            os.environ["PATH"] = f"{tools}:/usr/bin:/bin:/usr/sbin:/sbin"
            assert shutil.which("adb") is None
            with muse_cli() as muse:
                assert all(d["platform"] == "ios" for d in muse("devices")["devices"])
                wait_app(muse, device, bundle, pid)
                with lock(muse, device) as key:
                    match, = muse("find", "--id", "save", "--lock", key, "-a", bundle)["matches"]
                    assert match["text"] == "Save", match
                    print("without adb", device, match, flush=True)
        finally:
            os.environ["PATH"] = previous


def connection(pid):
    listing = output("lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:ESTABLISHED", "-Fn")
    endpoint, = [line for line in listing.splitlines() if line.startswith("n127.0.0.1:")]
    return endpoint


def expect_error(muse, status, code, *args):
    error = muse(*args, exit_code=status)
    assert error["code"] == code, error


def verify_ref(muse, target, found):
    match, = found["matches"]
    expanded = muse("tree", match["ref"], "--full", "--format", "json", *target)
    full = json.loads(Path(found["snapshotPath"]).read_text())
    assert expanded["snapshotPath"] == found["snapshotPath"], expanded
    assert full["snapshotId"] == expanded["snapshotId"] == found["snapshotId"], expanded
    node, = [n for n in walk(full["tree"]) if f"@{n['id']}" == match["ref"]]
    assert expanded["tree"] == [node] and node["testId"] == match["testId"], expanded
    return match["ref"]


def refresh(muse, target, previous):
    current = muse("tree", "--format", "json", *target)
    assert current["snapshotPath"] != previous["snapshotPath"], current
    assert current["snapshotId"] != previous["snapshotId"], current
    match, = previous["matches"]
    expect_error(muse, 3, "STALE_REF", "tree", match["ref"], *target)
    found = muse("find", "--id", match["testId"], *target)
    assert found["snapshotPath"] == current["snapshotPath"], found
    verify_ref(muse, target, found)
    return found


def verify_queue(muse, pid, first, second, android):
    # Hold the first capture so both cold finds overlap while other devices can still respond.
    with ThreadPoolExecutor() as workers:
        os.kill(pid, signal.SIGSTOP)
        try:
            pending = [workers.submit(muse, "find", "--id", "save", *first) for _ in range(2)]
            other = muse("find", "--id", "save", *second)
            demo = muse("find", "--id", "input_user", *android)
            assert all(not task.done() for task in pending)
        finally:
            os.kill(pid, signal.SIGCONT)
        initial, queued = [task.result() for task in pending]
    assert initial == queued, (initial, queued)
    assert len({result["snapshotPath"] for result in (initial, other, demo)}) == 3
    print("queued finds", initial, "other devices", other, demo, flush=True)
    return initial, other, demo


def verify_isolation(muse, devices, uikit, swiftui, pids):
    first, second, android = devices
    pid, other_pid, demo_pid = pids
    bundle = uikit[1]
    expected = {first: (bundle, pid, "ios"), second: (bundle, other_pid, "ios"),
                android: (ANDROID_APP, demo_pid, "android")}
    listed = muse("devices")["devices"]
    for device, (_, _, platform) in expected.items():
        entry, = [d for d in listed if d["id"] == device]
        assert entry["platform"] == platform and entry["state"] == "online", entry
    wait_app(muse, first, bundle, pid)
    wait_app(muse, second, bundle, other_pid)
    before = connection(pid), connection(other_pid)
    with ThreadPoolExecutor() as workers:
        scans = [workers.submit(muse, "apps", *args) for args in ((), ("-d", first), ("-d", second))]
        for task, selected in zip(scans, (devices, [first], [second])):
            apps = task.result()["apps"]
            assert all(app["deviceId"] in selected for app in apps if app["deviceId"] in devices), apps
            for device in selected:
                app_id, process, platform = expected[device]
                app, = [a for a in apps if a["deviceId"] == device and a["appId"] == app_id]
                assert app["target"] == f"{device}/{app_id}" and app["pid"] == process, app
                assert app["platform"] == platform, app
    assert before == (connection(pid), connection(other_pid))
    print("stable connections", before, expected, flush=True)
    expect_error(muse, 2, "AMBIGUOUS", "lock")
    with ExitStack() as stack:
        keys = [stack.enter_context(lock(muse, device)) for device in devices]
        a, b, c = [("--lock", key, "-a", f"{expected[d][0]}:{expected[d][1]}")
                   for d, key in zip(devices, keys)]
        expect_error(muse, 4, "DEVICE_BUSY", "lock", "-d", first)
        expect_error(muse, 2, "INVALID_ARGS", "tree", "-d", second, *a)
        expect_error(muse, 3, "NOT_FOUND", "tree", "--lock", keys[0], "-a", f"{bundle}:{other_pid}")
        expect_error(muse, 3, "NOT_FOUND", "tree", "--lock", keys[0], "-a", f"{second}/{bundle}")

        initial, other, demo = verify_queue(muse, pid, a, b, c)
        verify_ref(muse, a, initial)
        updated = refresh(muse, a, initial)
        verify_ref(muse, b, other)
        verify_ref(muse, c, demo)
        with launch(first, swiftui) as replacement:
            wait_app(muse, first, swiftui[1], replacement)
            wait_app(muse, first, bundle, pid, foreground=False)
            assert before == (connection(pid), connection(other_pid))
            expect_error(muse, 2, "AMBIGUOUS", "tree", "--lock", keys[0])
            expect_error(muse, 8, "APP_NOT_FOREGROUND", "tap", "100,100", *a)
            verify_ref(muse, a, updated)
            expect_error(muse, 8, "APP_NOT_FOREGROUND", "tree", *a)
            ref = verify_ref(muse, a, updated)
            expect_error(muse, 3, "STALE_REF", "tree", ref, "--lock", keys[0], "-a", swiftui[1])
        wait_app(muse, first, swiftui[1], None)
        verify_ref(muse, b, other)
        verify_ref(muse, c, demo)
        refresh(muse, b, other)
        refresh(muse, c, demo)
        print("background", first, "preserved and refreshed", second, android, flush=True)


def main():
    first = os.environ["MUSE_IOS_SIMULATOR"]
    second = os.environ["MUSE_IOS_SIMULATOR_2"]
    android = os.environ["MUSE_E2E_DEVICE"]
    assert first != second
    uikit, swiftui = product("UIKit"), product("SwiftUI")
    with launch(first, uikit) as pid, launch(second, uikit) as other_pid:
        verify_without_adb(first, uikit[1], pid)
        adb = ("adb", "-s", android, "shell")
        output(*adb, "am", "start", "-W", "--activity-clear-task", "-n", f"{ANDROID_APP}/.MainActivity")
        demo_pid = int(output(*adb, "pidof", ANDROID_APP))
        with muse_cli() as muse:
            verify_isolation(muse, (first, second, android), uikit, swiftui, (pid, other_pid, demo_pid))


if __name__ == "__main__":
    main()
