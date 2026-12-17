import json
import subprocess
import time
from pathlib import Path

from tap import android_scene, run_scenes
from ios import expand_node, running_scene, walk


def verify(run, name, read, via):
    muse, target = run.muse, run.target
    _, view, full = run.capture(None)
    nodes = list(walk(full["tree"]))
    button, = [n for n in nodes if n.get("testId") == "press"]
    other, = [n for n in nodes if n.get("text") == "Next"]
    ref, next_ref = f"@{button['id']}", f"@{other['id']}"
    events = []
    # AOSP added input motionevent in Android 10, before cmd input was introduced.
    interruptible = via != "adb" or int(subprocess.check_output(
        ["adb", "-s", run.device, "shell", "getprop", "ro.build.version.sdk"])) >= 29

    def wait(count):
        deadline = time.monotonic() + 5
        while True:
            try:
                lines = read().splitlines()
            except FileNotFoundError:
                lines = []
            if len(lines) >= len(events) + count:
                assert lines[:len(events)] == events
                return lines[len(events):]
            assert time.monotonic() < deadline, (events, lines)
            time.sleep(.01)

    def gesture(expected, duration=None, *, followed_by_next=False):
        lines = wait(4 if followed_by_next else 3)
        if followed_by_next:
            assert lines[3:] == ["next"], lines
            lines = lines[:3]
        print(run.device, lines, flush=True)
        assert lines[0].startswith("down ") and len(lines) == 3, lines
        assert expected in lines, lines
        up, = [line for line in lines if line.startswith("up ")]
        elapsed = int(up.split()[1]) - int(lines[0].split()[1])
        if duration is not None:
            assert duration - 20 <= elapsed <= duration + 150, elapsed
        events.extend(lines)
        if followed_by_next:
            events.append("next")
        return elapsed

    def frozen():
        assert expand_node(muse, target, button["id"], view) == button
        assert json.loads(Path(view["snapshotPath"]).read_text()) == full

    receipt = muse("tap", ref, *target)
    gesture("tap")
    point = receipt["point"]
    xy = f"{point['x']},{point['y']}"
    assert muse("longpress", ref, "--duration", "800", *target) == receipt
    gesture("long", 800)
    result = muse("longpress", xy, "--lock", target[-1])
    assert result == dict(deviceId=run.device, via=via, point=point, delivery="sent"), result
    gesture("long", 1000)
    frozen()

    with muse.start("longpress", ref, "--duration", "1300", *target) as holding:
        assert wait(1)[0].startswith("down ")
        with muse.start("longpress", ref, *target) as queued:
            time.sleep(.15)
            queued.terminate()
            queued.wait()
        error = muse("longpress", ref, "--timeout", "100ms", *target, exit_code=7)
        assert error["code"] == "TIMEOUT" and error["data"] == {"delivery": "not_sent"}, error
        assert muse("tap", next_ref, *target)["snapshotId"] == view["snapshotId"]
        assert json.loads(holding.communicate()[0])["data"] == receipt
    gesture("long", 1300, followed_by_next=True)

    with muse.start("longpress", ref, "--duration", "1200", *target) as holding:
        assert wait(1)[0].startswith("down ")
        time.sleep(.16)
        holding.terminate()
        holding.wait()

    assert muse("tap", next_ref, *target)["snapshotId"] == view["snapshotId"]
    elapsed = gesture("tap" if interruptible else "long", followed_by_next=True)
    assert (elapsed < 500 if interruptible else elapsed >= 1180), elapsed
    frozen()

    error = muse("longpress", ref, "--duration", "3000", "--timeout", "1500ms", *target, exit_code=7)
    print(error, flush=True)
    assert error["code"] == "TIMEOUT"
    assert error["data"]["delivery"] == "unknown"
    assert error["data"]["release"] in ("confirmed", "unknown")
    if not interruptible:
        assert error["data"]["release"] == "unknown"
    assert muse("tap", next_ref, *target)["snapshotId"] == view["snapshotId"]
    elapsed = gesture("long", followed_by_next=True)
    assert (elapsed < 2000 if interruptible else elapsed >= 2980), elapsed
    frozen()
    _, fresh, tree = run.capture(None)
    assert fresh["snapshotId"] != view["snapshotId"]
    assert any(n.get("text") == f"Holds {4 if interruptible else 5}" for n in walk(tree["tree"]))

    current, = [n for n in walk(tree["tree"]) if n.get("testId") == "press"]
    old = f"@{current['id']}"
    launch = android_scene if via == "adb" else running_scene
    with muse.start("longpress", old, "--duration", "1800", *target) as holding:
        assert wait(1)[0].startswith("down ")
        with launch(run.device, name) as pid:
            error = json.loads(holding.communicate()[0])["error"]
            print("Disconnect", error)
            assert error["code"] == "DISCONNECTED" and error["data"]["delivery"] == "unknown"
            assert error["data"]["release"] in ("confirmed", "unknown")
            deadline = time.monotonic() + 30
            while not any(a["appId"] == target[1] and a["pid"] == pid
                          for a in muse("apps", "-d", run.device)["apps"]):
                assert time.monotonic() < deadline
                time.sleep(.2)
            stale = muse("longpress", old, *target, exit_code=3)
            assert stale["code"] == "STALE_REF" and stale["data"]["delivery"] == "not_sent", stale


if __name__ == "__main__":
    run_scenes(["longpress"], verify)
