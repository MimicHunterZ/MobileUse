import json
import math
import time
from pathlib import Path

from tap import run_scenes
from ios import expand_node, walk


def verify(run, name, read, via):
    muse, target = run.muse, run.target
    _, view, full = run.capture(None)
    nodes = list(walk(full["tree"]))
    source, = [n for n in nodes if n.get("testId") == "source"]
    destination, = [n for n in nodes if n.get("text") == "Destination"]
    start, end = f"@{source['id']}", f"@{destination['id']}"
    scale = full["screen"]["scale"]
    events = []

    def wait(kind):
        deadline = time.monotonic() + 5
        while True:
            lines = read().splitlines()
            assert lines[:len(events)] == events
            new = lines[len(events):]
            if any(line.split()[0] == kind for line in new):
                return new
            assert time.monotonic() < deadline, new
            time.sleep(.02)

    def trace(action=None):
        if action:
            wait(action)
        lines = wait("up")
        events.extend(lines)
        frames = [line.split() for line in lines if " " in line]
        assert frames[0][0] == "down" and frames[-1][0] == "up", lines
        assert all(frame[0] == "move" for frame in frames[1:-1]), lines
        return lines, [(int(t), float(x)*scale, float(y)*scale) for _, t, x, y in frames]

    def near(frame, point):
        return abs(frame[1]-point["x"]) < 2 and abs(frame[2]-point["y"]) < 2

    def check(result, action):
        assert result["delivery"] == "sent" and result["via"] == via
        lines, frames = trace(action)
        assert lines.count(action) == 1 and len(frames) > 2, lines
        assert near(frames[0], result["point"]) and near(frames[-1], result["end"]), frames
        return frames

    result = muse("drag", start, end, "--hold", "800", "--duration", "400", "--pause", "300", *target)
    assert result["snapshotId"] == view["snapshotId"] and result["target"] == start and result["endTarget"] == end
    frames = check(result, "held")
    first = frames[1][0] - frames[0][0]
    last = frames[-1][0] - frames[-2][0]
    total = frames[-1][0] - frames[0][0]
    print(run.device, result, "first move, pause, total (ms)", first, last, total, flush=True)
    assert 780 <= first <= 950 and 270 <= last <= 430 and 1470 <= total <= 1700, frames
    assert near(frames[-2], result["end"])
    for key, node in (("point", source), ("end", destination)):
        box = node["bounds"]
        for axis, length in (("x", "width"), ("y", "height")):
            assert box[axis] <= result[key][axis] < box[axis]+box[length]

    xy = ",".join(str(result["point"][axis]) for axis in ("x", "y"))
    to = ",".join(str(result["end"][axis]) for axis in ("x", "y"))
    for a, b in [(xy, end), (start, to), (xy, to)]:
        receipt = muse("drag", a, b, "--lock", target[-1])
        expected = result.copy()
        if a == xy:
            del expected["target"]
        if b == to:
            del expected["endTarget"]
        if a == xy and b == to:
            del expected["snapshotId"]
        assert receipt == expected, receipt
        check(receipt, "dragged")

    short = muse("drag", xy, to, "--duration", "1", *target)
    _, frames = trace()
    assert len(frames) >= 3 and near(frames[-2], short["end"]), frames

    relative = muse("drag", start, "down", "--distance", "500", *target)
    check(relative, "dragged")
    assert relative["end"]["y"] == result["point"]["y"] + 500
    assert relative["end"]["x"] == result["point"]["x"]
    invalid = [(start, xy), (start, "right", "--distance", "99999")]
    if via == "indigo":
        width = full["screen"]["width"]
        for x in range(1, int(width)):
            adjacent = math.nextafter(float(x), math.inf)
            if x/width == adjacent/width:
                invalid.append((f"{x},500", f"{adjacent},500"))
                break
    for args in invalid:
        error = muse("drag", *args, *target, exit_code=2)
        assert error["code"] == "INVALID_ARGS" and error["data"] == {"delivery": "not_sent"}, error
    assert read().splitlines() == events

    with muse.start("drag", start, end, "--hold", "4000", *target) as holding:
        wait("down")
        holding.terminate()
        holding.wait()
    _, frames = trace()
    assert len(frames) == 2 and frames[-1][0]-frames[0][0] < 2000, frames
    assert near(frames[-1], result["point"])
    with muse.start("drag", start, end, "--duration", "4000", *target) as moving:
        wait("move")
        moving.terminate()
        moving.wait()
    _, frames = trace()
    assert result["point"]["y"] < frames[-1][2] < result["end"]["y"], frames

    error = muse("drag", start, end, "--pause", "4000", "--timeout", "2s", *target, exit_code=7)
    assert error["code"] == "TIMEOUT" and error["data"]["delivery"] == "unknown", error
    assert error["data"]["release"] in ("confirmed", "unknown"), error
    _, frames = trace()
    assert near(frames[-1], result["end"]) and frames[-1][0]-frames[0][0] < 2500, frames
    check(muse("drag", start, end, *target), "dragged")
    assert expand_node(muse, target, source["id"], view) == source
    assert json.loads(Path(view["snapshotPath"]).read_text()) == full
    _, fresh, _ = run.capture(None)
    assert fresh["snapshotId"] != view["snapshotId"]
    error = muse("drag", xy, end, *target, exit_code=3)
    assert error["code"] == "STALE_REF" and error["data"] == {"delivery": "not_sent", "ref": end}, error
    assert read().splitlines() == events


if __name__ == "__main__":
    run_scenes(["drag"], verify)
