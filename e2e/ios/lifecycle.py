import json
import os
import signal
import socket
import time
from contextlib import contextmanager
from pathlib import Path

from session import muse_cli, output, running_app, wait_app, walk


def cancel_refreshes(home, lock, *apps):
    with socket.socket(socket.AF_UNIX) as client, client.makefile("rb") as replies:
        client.settimeout(10)
        client.connect(str(home / "mused.sock"))

        def send(**message):
            payload = json.dumps(message).encode()
            client.sendall(len(payload).to_bytes(4, "big") + payload)

        def sync(request_id, method, **params):
            send(id=request_id, method=method, params=params)
            size = int.from_bytes(replies.read(4), "big")
            response = json.loads(replies.read(size))
            assert response["id"] == request_id and "result" in response, response

        sync("hello", "cli.hello", protocol=1)
        for app in apps:
            send(id=app, method="tree.get", params={"app": app, "lock": lock})
        # A non-queued round trip on the same stream orders cancellation after dispatch.
        sync("started", "lock.list")
        for app in reversed(apps):
            send(id=app)
        sync("cancelled", "lock.list")


@contextmanager
def paused(pid):
    os.kill(pid, signal.SIGSTOP)
    try:
        yield
    finally:
        os.kill(pid, signal.SIGCONT)


def node(snapshot, name):
    match, = [item for item in walk(snapshot["tree"]) if item.get("testId") == name]
    return match


def ids(snapshot):
    return {item["id"] for item in walk(snapshot["tree"] + snapshot["pages"])}


def verify(muse, device, bundle, pid, lock):
    target = ("--app", bundle, "--lock", lock)
    files = {}

    def find():
        return muse("find", "--id", "field", *target)

    def tree(*args, exit_code=0):
        return muse("tree", *args, "--format", "json", "--full", *target, exit_code=exit_code)

    def same(snapshot):
        found = find()
        field, = found["matches"]
        expected = node(snapshot, "field")
        assert field["ref"] == f"@{expected['id']}" and field["text"] == expected["text"], field
        expanded = tree(field["ref"])
        assert expanded["tree"] == [expected], expanded
        for key in ("snapshotId", "snapshotPath"):
            assert found[key] == expanded[key] == snapshot[key], found

    def published(view):
        path = Path(view["snapshotPath"])
        snapshot = json.loads(path.read_text())
        assert snapshot["snapshotId"] == view["snapshotId"] and path not in files, view
        if "tree" in view:
            assert view["tree"] == snapshot["tree"], view
        else:
            match, = view["matches"]
            assert match["ref"] == f"@{node(snapshot, 'field')['id']}", match
        files[path] = snapshot
        assert set(path.parent.glob("tree-*.json")) == files.keys(), path
        current = dict(snapshot, snapshotPath=str(path))
        same(current)
        print(view["snapshotId"], path, "field", node(snapshot, "field")["text"], flush=True)
        return current

    def stale(snapshot):
        ref = f"@{node(snapshot, 'field')['id']}"
        error = tree(ref, exit_code=3)
        assert error["code"] == "STALE_REF", error
        path = Path(snapshot["snapshotPath"])
        assert set(path.parent.glob("tree-*.json")) == files.keys(), path
        assert json.loads(path.read_text()) == files[path], path

    def recover(previous):
        stale(previous)
        current = published(find())
        assert min(ids(current)) > max(ids(previous)), current
        return current

    initial = published(tree())
    assert node(initial, "field")["text"] == "Draft"
    assert not node(initial, "field")["state"]["focused"]
    assert not node(initial, "toggle")["state"]["checked"]
    os.kill(pid, signal.SIGUSR1)
    same(initial)
    frozen = tree(f"@{initial['tree'][0]['id']}")
    assert frozen["tree"] == initial["tree"][:1], frozen
    edited = published(tree())
    stale(initial)
    assert min(ids(edited)) > max(ids(initial))
    assert node(edited, "field")["text"] == "Edited"
    assert node(edited, "field")["state"]["focused"]
    assert node(edited, "toggle")["state"]["checked"]
    moved = node(initial, "marker")["bounds"]["y"] - node(edited, "marker")["bounds"]["y"]
    assert moved == 80 * edited["screen"]["scale"], moved

    home = Path(edited["snapshotPath"]).parent.parent
    cancel_refreshes(home, lock, f"{bundle}:0", bundle)
    same(edited)
    with paused(pid):
        cancel_refreshes(home, lock, bundle)
    current = recover(edited)
    with paused(pid):
        error = tree("--timeout", "500ms", exit_code=7)
        assert error["code"] == "TIMEOUT", error
    current = recover(current)
    print("cancelled discovery, queued and active refresh, timed out", flush=True)

    output("xcrun", "simctl", "launch", device, "com.apple.Preferences")
    wait_app(muse, device, bundle, pid, foreground=False)
    with paused(pid):
        # Exceed the ping interval plus the pong timeout with the app suspended.
        time.sleep(16)
        same(current)
        field = f"@{node(current, 'field')['id']}"
        for args in [("tap", field), ("tap", "100,100"), ("swipe", "up"), ("key", "HOME")]:
            error = muse(*args, *target, exit_code=8)
            assert error["code"] == "APP_NOT_FOREGROUND" and error["data"]["delivery"] == "not_sent", error
        same(current)
        assert tree(exit_code=8)["code"] == "APP_NOT_FOREGROUND"
        same(current)
        path = Path(current["snapshotPath"])
        assert json.loads(path.read_text()) == files[path]
    output("xcrun", "simctl", "launch", device, bundle)
    wait_app(muse, device, bundle, pid)
    same(current)
    previous = current
    current = published(tree())
    stale(previous)
    assert node(current, "field")["text"] == "Edited"

    launch = output("xcrun", "simctl", "launch", "--terminate-running-process", device, bundle)
    new_pid = int(launch.rsplit(": ", 1)[1])
    assert new_pid != pid, launch
    wait_app(muse, device, bundle, new_pid)
    restarted = recover(current)
    assert node(restarted, "field")["text"] == "Draft"
    print("resumed", pid, "restarted", new_pid, flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse, running_app(device, "Lifecycle") as (bundle, pid):
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            verify(muse, device, bundle, pid, lock)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
