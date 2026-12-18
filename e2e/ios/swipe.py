import json
import os
import signal
import time
from pathlib import Path

from lifecycle import node
from session import muse_cli, running_app, wait_app, walk
from startup import output
from tap import helper_pid


def ref(item):
    return f"@{item['id']}"


def swiftui(muse, device, target, folder, pid):
    file = folder / f"callbacks-{pid}"
    file.unlink(missing_ok=True)

    def first_row():
        snapshot = muse("tree", "--format", "json", "--full", *target)
        row, = [n for n in walk(snapshot["tree"]) if n.get("text") == "内容 0"]
        return snapshot, row["bounds"]["y"]

    snapshot, initial = first_row()
    scale = snapshot["screen"]["scale"]
    box = node(snapshot, "scroll-drag")["bounds"]
    x = box["x"] + box["width"] // 2
    y = box["y"] + box["height"] // 2
    start = f"{x},{y}"
    horizontal = muse("swipe", start, f"{x + 85 * scale},{y}", *target)
    assert horizontal["point"] == dict(x=x, y=y) and horizontal["end"] == dict(x=x + 85 * scale, y=y)
    time.sleep(.55)
    _, after = first_row()
    assert file.read_text() == "横拖" and after == initial, (horizontal, initial, after)
    vertical = muse("swipe", start, "up", "--distance", str(95 * scale), *target)
    assert vertical["point"] == dict(x=x, y=y) and vertical["end"] == dict(x=x, y=y - 95 * scale)
    time.sleep(.55)
    _, after = first_row()
    callbacks = file.read_text().split("、")
    print(device, horizontal, vertical, callbacks, initial, after, flush=True)
    assert callbacks in (["横拖"], ["横拖", "纵拖"]) and after <= initial
    assert "纵拖" in callbacks or after < initial
    file.unlink()


def uikit(muse, device, target, folder, pid):
    pan = folder / f"pan-{pid}"
    pan.unlink(missing_ok=True)

    def snapshot():
        return muse("tree", "--format", "json", "--full", *target)

    def scroll(tree):
        view, = [n for n in walk(tree["tree"]) if "scroll" in n["actions"] and n["simpleName"] == "UIScrollView"]
        return ref(view)

    tree = snapshot()
    marker = node(tree, "marker")
    receipt = muse("swipe", scroll(tree), "up", "--duration", "700", *target)
    assert receipt["snapshotId"] == tree["snapshotId"] and pan.exists(), receipt
    frozen = muse("tree", ref(marker), "--full", "--format", "json", *target)
    assert frozen["tree"] == [marker] and frozen["snapshotId"] == tree["snapshotId"]
    tree = snapshot()
    moved = node(tree, "marker")["bounds"]["y"]
    print(device, receipt, marker["bounds"]["y"], moved, flush=True)
    assert moved < marker["bounds"]["y"]
    for action in ("cancel", "timeout", "unlock", "expiry", "disconnect"):
        if action == "expiry":
            muse("unlock", "--lock", target[-1])
            target[-1] = muse("lock", "-d", device, "--ttl", "1500ms")["lockId"]
        if action == "disconnect":
            old = helper_pid(muse, device)
        pan.unlink(missing_ok=True)
        args = ["swipe", scroll(tree), "up", "--distance", "0.8", "--duration", "3000", *target]
        if action == "timeout":
            args.extend(["--timeout", "1500ms"])
        with muse.start(*args) as proc:
            deadline = time.monotonic() + 3
            while not pan.exists():
                assert proc.poll() is None and time.monotonic() < deadline, (action, proc.communicate())
                time.sleep(.01)
            if action == "cancel":
                proc.terminate()
            elif action == "unlock":
                muse("unlock", "-d", device, "--force")
                target[-1] = muse("lock", "-d", device)["lockId"]
            elif action == "expiry":
                while any(lock["lockId"] == target[-1] for lock in muse("locks")["locks"]):
                    assert proc.poll() is None
                    time.sleep(.05)
                target[-1] = muse("lock", "-d", device)["lockId"]
                assert proc.poll() is None
            elif action == "disconnect":
                os.kill(old, signal.SIGKILL)
            body = proc.communicate()[0]
            if action == "expiry":
                receipt = json.loads(body)["data"]
                assert receipt["delivery"] == "sent" and receipt["snapshotId"] == tree["snapshotId"], receipt
            elif action != "cancel":
                error = json.loads(body)["error"]
                expected = dict(timeout="TIMEOUT", unlock="LOCK_REQUIRED", disconnect="DISCONNECTED")
                assert error["code"] == expected[action] and error["data"]["delivery"] == "unknown", error
                assert error["data"]["release"] == "confirmed", error
        print(device, action, body, flush=True)
        toggle = node(tree, "toggle")
        assert muse("tap", ref(toggle), *target)["snapshotId"] == tree["snapshotId"]
        if action == "disconnect":
            assert helper_pid(muse, device) != old
        tree = snapshot()
        assert node(tree, "toggle")["state"]["checked"] != toggle["state"]["checked"], action
    pan.unlink()


if __name__ == "__main__":
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse:
        for host, arguments, verify in [("Interactions", ("-scenario", "gestures"), swiftui), ("Lifecycle", (), uikit)]:
            with running_app(device, host, *arguments) as (bundle, pid):
                wait_app(muse, device, bundle, pid)
                folder = Path(output("xcrun", "simctl", "get_app_container", device, bundle, "data")) / "tmp"
                target = ["--app", bundle, "--lock", muse("lock", "-d", device)["lockId"]]
                try:
                    verify(muse, device, target, folder, pid)
                finally:
                    muse("unlock", "--lock", target[-1])
