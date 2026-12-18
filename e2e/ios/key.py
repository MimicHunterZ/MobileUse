import os
import signal
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack

from lifecycle import node
from session import muse_cli, output, running_app, wait_app


def rejected(muse, args, code, exit_code):
    error = muse("key", *args, exit_code=exit_code)
    assert error["code"] == code and error["data"]["delivery"] == "not_sent", error


def verify(muse, devices, hosts):
    targets = {}
    snapshots = {}

    def tree(device, *args, exit_code=0):
        return muse("tree", *args, "--format", "json", "--full", *targets[device], exit_code=exit_code)

    def key(device, name):
        args = targets[device] if name != "DELETE" else targets[device][:2]
        receipt = muse("key", name, *args)
        assert receipt == dict(deviceId=device, key=name, via="indigo", delivery="sent"), receipt
        print(device, receipt, flush=True)

    def frozen(device):
        snapshot = snapshots[device]
        field = node(snapshot, "field")
        current = tree(device, f"@{field['id']}")
        assert current["snapshotId"] == snapshot["snapshotId"] and current["tree"] == [field], current

    for device, (bundle, pid) in hosts.items():
        wait_app(muse, device, bundle, pid)
        os.kill(pid, signal.SIGUSR1)
        rejected(muse, ["DELETE", "-d", device], "LOCK_REQUIRED", 4)
        expired = muse("lock", "-d", device, "--ttl", "50ms")["lockId"]
        time.sleep(.08)
        rejected(muse, ["DELETE", "--lock", expired], "LOCK_REQUIRED", 4)
        lock = muse("lock", "-d", device)["lockId"]
        target = ("--lock", lock, "--app", f"{bundle}:{pid}")
        targets[device] = target
        rejected(muse, ["DELETE", "--lock", lock, "--app", f"{bundle}:0"], "NOT_FOUND", 3)
        rejected(muse, ["BACK", *target], "UNSUPPORTED", 6)
        snapshots[device] = tree(device)
        field = node(snapshots[device], "field")
        assert field["text"] == "Edited" and field["state"]["focused"], field
        assert node(snapshots[device], "marker")["text"] == "Item"

    with ThreadPoolExecutor() as pool:
        list(pool.map(key, devices, ["DELETE", "ENTER"]))
    first, second = devices
    for device in devices:
        frozen(device)
        current = tree(device)
        text = node(current, "field")["text"]
        marker = node(current, "marker")["text"]
        expected = ("Edite", "Item") if device == first else ("Edited", "Submitted Edited")
        assert (text, marker) == expected, (device, text, marker)
    os.kill(hosts[second][1], signal.SIGUSR1)
    assert node(tree(second), "field")["state"]["focused"]
    key(second, "DELETE")
    for device in devices:
        key(device, "ENTER")
        snapshots[device] = tree(device)
        assert node(snapshots[device], "marker")["text"] == "Submitted Edite", snapshots[device]

    for device in devices:
        bundle, pid = hosts[device]
        key(device, "HOME")
        wait_app(muse, device, bundle, pid, foreground=False)
        frozen(device)
        rejected(muse, ["DELETE", *targets[device]], "APP_NOT_FOREGROUND", 8)
        if device == first:
            frozen(second)
        output("xcrun", "simctl", "launch", device, bundle)
        wait_app(muse, device, bundle, pid)
        frozen(device)
        assert node(tree(device), "field")["text"] == "Edite"
        muse("unlock", *targets[device][:2])


if __name__ == "__main__":
    devices = sys.argv[1:]
    assert len(set(devices)) == len(devices) == 2
    with muse_cli() as muse, ExitStack() as stack:
        hosts = {device: stack.enter_context(running_app(device, "Lifecycle")) for device in devices}
        verify(muse, devices, hosts)
