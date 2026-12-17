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
        assert request(f"press {stale} 300 570 {deadline} 50 300 570") == "changed"
        assert request(f"press {current} 300 570 0 50 300 570") == "expired"
        start = time.monotonic()
        assert request(f"press {current} 300 570 {deadline} 50 300 570") == "sent"
        print(device, "50 ms tap, helper ACK", round((time.monotonic() - start) * 1000), "ms")


def launch(device, bundle):
    result = output("xcrun", "simctl", "launch", device, bundle, "-recordTaps", "YES")
    return int(result.rsplit(": ", 1)[1])


def references(muse, device, bundle, target, *, legacy):
    result = output("xcrun", "simctl", "launch", device, bundle, "-referenceTaps", "YES")
    pid = int(result.rsplit(": ", 1)[1])
    wait_app(muse, device, bundle, pid)

    container = output("xcrun", "simctl", "get_app_container", device, bundle, "data")
    keyboard = Path(container) / "tmp" / f"keyboard-{pid}"
    keyboard.unlink(missing_ok=True)

    def wait_keyboard(state):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if keyboard.exists():
                values = keyboard.read_text().split()
                if values[0] == state:
                    if state == "shown":
                        assert float(values[1]) <= 740 and float(values[2]) >= 790, values
                    keyboard.unlink()
                    return
            time.sleep(0.05)
        raise AssertionError((state, keyboard.read_text() if keyboard.exists() else None))

    def snapshot(expected):
        tree = muse("tree", "--format", "json", "--full", *target)
        nodes = {n["testId"]: n for n in walk(tree["tree"]) if "testId" in n}
        window = nodes["offset"]
        assert window.get("value", "").split() == expected, (window.get("value"), expected)
        if legacy:
            print(device, "AppDelegate window", window["ext"], flush=True)
        else:
            assert window["ext"]["sceneId"]
        assert window["ext"]["window"]["touchable"]
        assert tree["screen"]["windowOrigin"] == dict(x=60, y=240)
        return tree, nodes

    def ref(name):
        return "@" + str(nodes[name]["id"])

    def click(name, x, y):
        result = muse("tap", ref(name), *target)
        assert result == dict(deviceId=device, via="indigo", delivery="sent",
                              point=dict(x=x * 3, y=y * 3), target=ref(name),
                              snapshotId=tree["snapshotId"]), (name, result)

    def reject(reference, code, status):
        error = muse("tap", reference, *target, exit_code=status)
        assert error["code"] == code and error["data"]["delivery"] == "not_sent", error

    def check_keyboard():
        click("editor", 250, 125)
        wait_keyboard("shown")
        reject(ref("behindKeyboard"), "NOT_HITTABLE", 3)
        click("dismiss", 35, 285)
        wait_keyboard("hidden")
        click("behindKeyboard", 100, 765)

    tree, nodes = snapshot([])
    if legacy:
        check_keyboard()
        snapshot(["dismiss", "behindKeyboard"])
        return

    original = ref("item-A")
    assert nodes["under"]["visibility"]["byId"] == nodes["transparent"]["id"]
    assert "hitPath" in nodes["rotated"]["ext"]
    assert nodes["virtual"]["origin"] == "a11y"
    reject(ref("missing"), "UNSUPPORTED", 6)
    muse("tap", "570,570", *target)
    click("item-A", 100, 190)
    helper = helper_pid(muse, device)
    os.kill(helper, signal.SIGSTOP)
    try:
        error = muse("tap", original, "--timeout", "300ms", *target, exit_code=7)
        assert error["code"] == "TIMEOUT", error
    finally:
        try:
            os.kill(helper, signal.SIGCONT)
        except ProcessLookupError:
            pass
    click("item-A", 100, 190)
    click("under", 100, 355)
    click("pass", 250, 355)
    click("virtual", 80, 425)
    click("absolute", 80, 425)
    assert nodes["behindDiamond"]["ext"]["occlusion"]["coverage"] == "path"
    diamond = muse("tap", ref("behindDiamond"), *target)
    assert diamond["target"] == ref("behindDiamond") and diamond["delivery"] == "sent"
    assert abs(diamond["point"]["x"] - 570) > 106, diamond
    assert nodes["behindPartial"]["ext"]["occlusion"]["remaining"] == [
        dict(x=150, y=2025, width=240, height=150)]
    click("behindPartial", 90, 700)
    assert nodes["thin"]["ext"]["occlusion"]["remaining"] == [
        dict(x=915, y=1635, width=1, height=150)]
    click("thin", 305, 570)
    assert nodes["translated"]["ext"]["occlusion"]["remaining"] == [
        dict(x=885, y=1200, width=1, height=150)]
    click("translated", 295, 425)
    click("clipped", 70, 495)
    click("rotated", 250, 495)
    click("move", 100, 125)
    click("item-A", 100, 190)
    frozen = muse("tree", original, "--format", "json", "--full", *target)
    assert frozen["snapshotId"] == tree["snapshotId"] and frozen["tree"] == [nodes["item-A"]]
    expected = ["cover", "item-A", "item-A", "transparent", "pass", "host", "host", "behindDiamond", "behindPartial", "thin", "translated", "clipped", "rotated", "move"]
    tree, nodes = snapshot(expected)
    reject(original, "STALE_REF", 3)
    click("item-A", 190, 285)
    check_keyboard()
    click("show", 100, 570)
    expected += ["item-A", "dismiss", "behindKeyboard", "show"]
    tree, nodes = snapshot(expected)
    assert nodes["under"]["visibility"]["kind"] == "blocked"
    click("under", 100, 355)
    expected.append("modal")
    tree, nodes = snapshot(expected)
    print(device, "UIKit callbacks", expected, flush=True)
    return ref("item-A")


def main(devices, command, helper_path):
    assert len(devices) == 2 and devices[0] != devices[1]
    app, bundle = build("Geometry", "debug", check_startup=False)
    legacy_app, legacy_bundle = build("LegacyGeometry", "debug", check_startup=False)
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
            stack.callback(subprocess.run, ["xcrun", "simctl", "terminate", device, bundle])
            lock = muse("lock", "-d", device)["lockId"]
            stack.callback(muse, "unlock", "--lock", lock)
            target = ("--lock", lock, "--app", bundle)
            output("xcrun", "simctl", "install", device, legacy_app)
            try:
                references(muse, device, legacy_bundle, ("--lock", lock, "--app", legacy_bundle), legacy=True)
            finally:
                subprocess.run(["xcrun", "simctl", "terminate", device, legacy_bundle])
            wait_app(muse, device, legacy_bundle, None)
            stale = references(muse, device, bundle, target, legacy=False)
            output("xcrun", "simctl", "terminate", device, bundle)
            wait_app(muse, device, bundle, None)
            entry = wait_app(muse, device, bundle, launch(device, bundle))
            error = muse("tap", stale, *target, exit_code=3)
            assert error["code"] == "STALE_REF", error
            hosts[device] = (entry, target)

        for i, device in enumerate(devices):
            entry, target = hosts[device]
            probe = stack.enter_context(subprocess.Popen(
                ["xcrun", "simctl", "spawn", device, helper_path.with_name("muse-orientation")],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE))
            check_orientation(probe, b"1")
            tap(muse, device, *target[:2])
            helper = helper_pid(muse, device)
            check(muse, hosts[devices[1-i]][1], 90 if i else 0, 6 if i else 0)
            snapshot = check(muse, target, 0, 1)
            tap(muse, device, *target)
            frozen = muse("tree", "@" + str(snapshot["tree"][0]["id"]), "--format", "json", *target)
            assert frozen["snapshotId"] == snapshot["snapshotId"]
            error = muse("tap", f'{snapshot["screen"]["width"]},0', *target, exit_code=2)
            assert error["code"] == "INVALID_ARGS" and error["data"]["delivery"] == "not_sent", error
            error = muse("tap", "300,570", *target[:2], "--app", f"{bundle}:{entry['pid'] + 1}", exit_code=3)
            assert error["code"] == "NOT_FOUND" and error["data"]["delivery"] == "not_sent", error
            error = muse("tap", "@1", *target, exit_code=3)
            assert error["code"] == "STALE_REF" and error["data"]["delivery"] == "not_sent", error
            portrait = check(muse, target, 0, 2)
            for _ in range(2):
                os.kill(entry["pid"], signal.SIGUSR1)
                time.sleep(1)
            reference = "@" + str(portrait["tree"][0]["id"])
            error = muse("swipe", reference, "up", *target, exit_code=2)
            assert error["code"] == "INVALID_ARGS" and error["data"]["delivery"] == "not_sent", error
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
            diagonal = muse("swipe", "450,420", "300,570", *target)
            assert diagonal["point"] == dict(x=450, y=420) and diagonal["end"] == dict(x=300, y=570)
            check(muse, target, 90, 6)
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
            start = time.monotonic()
            result = muse("longpress", "300,570", "--duration", "800", *target)
            assert time.monotonic() - start >= .8
            assert result == dict(deviceId=device, via="indigo", delivery="sent", point=dict(x=300, y=570))
            check(muse, target, restored["rotation"], 2)


if __name__ == "__main__":
    main(sys.argv[1:], ("node", CLI), HELPER)
