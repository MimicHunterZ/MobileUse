import json
import time
from pathlib import Path

from tap import run_scenes
from ios import expand_node, walk


def verify(run, name, read, via):
    muse, target = run.muse, run.target

    def wait(count):
        deadline = time.monotonic() + 5
        while True:
            events = read().splitlines()
            if len(events) >= count:
                return events
            assert time.monotonic() < deadline, events
            time.sleep(.05)

    _, view, full = run.capture(None)
    row, = [n for n in walk(full["tree"]) if n.get("testId") == "item-1"]
    ref = f"@{row['id']}"
    receipt = muse("tap", ref, *target)
    point = receipt["point"]
    xy = f"{point['x']},{point['y']}"
    assert muse("longpress", ref, "--duration", "800", *target) == receipt
    horizontal = muse("swipe", xy, "right", "--distance", "0.25", *target)
    assert horizontal["point"] == point and horizontal["end"]["x"] > point["x"], horizontal
    assert horizontal["end"]["y"] == point["y"], horizontal
    expected = ["tap 1", "long 1", "horizontal 1"]
    assert wait(3) == expected, read()

    vertical = muse("swipe", ref, "up", *target)
    assert vertical["snapshotId"] == view["snapshotId"] and vertical["target"] == ref
    assert vertical["delivery"] == "sent" and vertical["via"] == via
    start, end = vertical["point"], vertical["end"]
    assert start["x"] == end["x"] and start["y"] > end["y"]
    box = row["bounds"]
    assert box["y"] <= end["y"] < start["y"] < box["y"] + box["height"]
    events = wait(4)
    assert events[:-1] == expected and events[-1].startswith("offset "), events
    offset = float(events[-1].split()[1])
    assert offset > 0, events
    assert expand_node(muse, target, row["id"], view) == row
    assert json.loads(Path(view["snapshotPath"]).read_text()) == full
    assert muse("tap", ref, *target) == receipt

    _, fresh, tree = run.capture(None)
    assert fresh["snapshotId"] != view["snapshotId"]
    moved, = [n for n in walk(tree["tree"]) if n.get("testId") == "item-1"]
    delta = box["y"] - moved["bounds"]["y"]
    assert abs(delta - offset * full["screen"]["scale"]) <= 1, (delta, events)
    updated = muse("tap", f"@{moved['id']}", *target)
    assert updated["snapshotId"] == fresh["snapshotId"]
    assert updated["point"]["y"] < point["y"]
    old_index = 1 + (point["y"] - moved["bounds"]["y"]) // box["height"]
    assert wait(6) == [*events, f"tap {old_index}", "tap 1"], read()
    print(run.device, horizontal, vertical, read().splitlines(), delta, "px", flush=True)


if __name__ == "__main__":
    run_scenes(["swipe"], verify)
