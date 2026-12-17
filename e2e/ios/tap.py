import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from session import CLI, muse_cli, wait_app, walk
from startup import build, output

HELPER = CLI.parents[2] / "mused/dist/muse-indigo"


def check(muse, target, rotation, count):
    snapshot = muse("tree", "--format", "json", "--full", *target)
    screen = snapshot["screen"]
    assert screen["scale"] == 3 and screen["rotation"] in (0, 90), screen
    if rotation is not None:
        assert screen["rotation"] == rotation, screen
    assert screen["windowOrigin"]["x"] > 0
    window, = [n for n in walk(snapshot["tree"]) if n.get("testId") == "offset"]
    assert window.get("value", "").split() == ["100,190"] * count, (window.get("value"), count)
    return snapshot


def tap(muse, device, *target):
    start = time.monotonic()
    result = muse("tap", "300,570", *target)
    print(device, result, round((time.monotonic() - start) * 1000), "ms", flush=True)
    assert result == dict(deviceId=device, via="indigo", delivery="sent", point=dict(x=300, y=570))


def helper_pid(muse, device):
    daemon = muse("daemon", "status")["pid"]
    pid, = output("pgrep", "-P", str(daemon), "-f", f"muse-indigo .*{device}$").split()
    return int(pid)


def check_orientation(probe, expected):
    probe.stdin.write(b"?")
    probe.stdin.flush()
    assert probe.stdout.read(1) == expected


def check_transport(helper, device, portrait):
    with subprocess.Popen([helper, output("xcode-select", "-p"), device],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        def request(line):
            print(line, file=proc.stdin, flush=True)
            return proc.stdout.readline().strip()

        current = request("screen")
        assert current == f'{portrait["height"]} {portrait["width"]} 90', current
        stale = f'{portrait["width"]} {portrait["height"]} 0'
        deadline = int(time.time() * 1000) + 10000
        assert request(f"tap {stale} 300 570 {deadline}") == "changed"
        assert request(f"tap {current} 300 570 0") == "expired"
        start = time.monotonic()
        assert request(f"tap {current} 300 570 {deadline}") == "sent"
        print(device, "50 ms tap, helper ACK", round((time.monotonic() - start) * 1000), "ms")


def launch(device, bundle):
    result = output("xcrun", "simctl", "launch", device, bundle, "-recordTaps", "YES")
    return int(result.rsplit(": ", 1)[1])


def main(devices, command, helper_path):
    assert len(devices) == 2 and devices[0] != devices[1]
    app, bundle = build("Geometry", "debug", check_startup=False)
    with ExitStack() as stack:
        tools = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        for name in ("node", "xcrun"):
            (tools / name).symlink_to(shutil.which(name))
        path = os.environ["PATH"]
        try:
            os.environ["PATH"] = str(tools)
            muse = stack.enter_context(muse_cli(command=command))
        finally:
            os.environ["PATH"] = path
        hosts = {}
        for device in devices:
            output("xcrun", "simctl", "install", device, app)
            pid = launch(device, bundle)
            stack.callback(subprocess.run, ["xcrun", "simctl", "terminate", device, bundle])
            entry = wait_app(muse, device, bundle, pid)
            lock = muse("lock", "-d", device)["lockId"]
            stack.callback(muse, "unlock", "--lock", lock)
            hosts[device] = (entry, ("--lock", lock, "--app", bundle))

        for i, device in enumerate(devices):
            entry, target = hosts[device]
            probe = stack.enter_context(subprocess.Popen(
                ["xcrun", "simctl", "spawn", device, helper_path.with_name("muse-orientation")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE))
            check_orientation(probe, b"1")
            tap(muse, device, *target[:2])
            helper = helper_pid(muse, device)
            check(muse, hosts[devices[1-i]][1], 90 if i else 0, 5 if i else 0)
            snapshot = check(muse, target, 0, 1)
            tap(muse, device, *target)
            frozen = muse("tree", "@" + str(snapshot["tree"][0]["id"]), "--format", "json", *target)
            assert frozen["snapshotId"] == snapshot["snapshotId"]
            error = muse("tap", f'{snapshot["screen"]["width"]},0', *target, exit_code=2)
            assert error["code"] == "INVALID_ARGS" and error["data"]["delivery"] == "not_sent", error
            error = muse("tap", "300,570", *target[:2], "--app", f"{bundle}:{entry['pid'] + 1}", exit_code=3)
            assert error["code"] == "NOT_FOUND" and error["data"]["delivery"] == "not_sent", error
            error = muse("tap", "@1", *target, exit_code=6)
            assert error["code"] == "UNSUPPORTED" and error["data"]["delivery"] == "not_sent", error
            check(muse, target, 0, 2)
            for _ in range(2):
                os.kill(entry["pid"], signal.SIGUSR1)
                time.sleep(1)
            check(muse, target, 90, 2)
            check_orientation(probe, b"4")
            probe.stdin.close()
            assert probe.wait() == 0
            tap(muse, device, *target)
            check(muse, target, 90, 3)
            assert helper_pid(muse, device) == helper
            os.kill(helper, signal.SIGKILL)
            tap(muse, device, *target)
            assert helper_pid(muse, device) != helper
            check(muse, target, 90, 4)
            check_transport(helper_path, device, snapshot["screen"])
            check(muse, target, 90, 5)
            assert wait_app(muse, device, bundle, entry["pid"]) == entry

        for device in devices:
            _, target = hosts[device]
            output("xcrun", "simctl", "shutdown", device)
            try:
                assert device not in [d["id"] for d in muse("devices")["devices"]]
                error = muse("tap", "300,570", *target[:2], exit_code=8)
                assert error["code"] == "DISCONNECTED" and error["data"]["delivery"] == "not_sent", error
            finally:
                output("xcrun", "simctl", "bootstatus", device, "-b")
            wait_app(muse, device, bundle, launch(device, bundle))
            restored = check(muse, target, None, 0)["screen"]
            print(device, "after reboot", restored)
            tap(muse, device, *target)
            check(muse, target, restored["rotation"], 1)


if __name__ == "__main__":
    main(sys.argv[1:], ("node", CLI), HELPER)
