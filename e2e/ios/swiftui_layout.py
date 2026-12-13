import json
import os
import re
import signal
import subprocess
import time
from collections import Counter
from pathlib import Path

from session import muse_cli, output, running_app, wait_app, walk
from startup import BUILD


def edges(rect):
    x, y = rect["x"], rect["y"]
    return x, y, x + rect["width"], y + rect["height"]


def color_edges(image, color):
    geometry = output("magick", image, "-alpha", "off", "-fuzz", "4%", "-fill", "black",
                      "+opaque", color, "-format", "%@", "info:")
    width, height, x, y = map(int, re.fullmatch(r"(\d+)x(\d+)\+(\d+)\+(\d+)", geometry).groups())
    assert width > 0 and height > 0, (color, image)
    return x, y, x + width, y + height


def compare(actual, expected):
    error = max(abs(a - b) for a, b in zip(actual, expected))
    assert error <= 1, (actual, expected)
    return error


def verify_layout(nodes):
    geometry = Counter(n["ext"]["geometry"] for n in nodes if n["origin"] == "swiftui")
    assert set(geometry) == {"layout", "drawing", "mount", "children", "shared"}, geometry
    for node in nodes:
        source = node.get("ext", {}).get("geometry")
        children = node.get("children", [])
        if source == "mount":
            native, = [n for n in children if n["origin"] == "uikit"]
            assert node["bounds"] == native["bounds"]
        if source == "children":
            independent = [edges(n["bounds"]) for n in children if n["ext"]["geometry"] != "shared"]
            left, top, right, bottom = zip(*independent)
            compare(edges(node["bounds"]), (min(left), min(top), max(right), max(bottom)))
        if any(n.get("ext", {}).get("geometry") == "shared" for n in children):
            assert len([n for n in children if n["origin"] == "swiftui"]) == 1
    return geometry


def verify(muse, target, device, step):
    compact = muse("tree", "--format", "json", *target)
    full = json.loads(Path(compact["snapshotPath"]).read_text())
    assert full["snapshotId"] == compact["snapshotId"] and full["screen"] == compact["screen"]
    folder = BUILD / "layout" / device
    folder.mkdir(exist_ok=True, parents=True)
    (folder / f"{step}.json").write_text(json.dumps(full, ensure_ascii=False))
    image = folder / f"{step}.png"
    subprocess.run(["xcrun", "simctl", "io", device, "screenshot", image], check=True)
    nodes = list(walk(full["tree"]))
    geometry = verify_layout(nodes)
    scale = full["screen"]["scale"]
    assert full["screen"]["unit"] == "px" and scale > 1
    displayed = {n["id"] for n in walk(compact["tree"])}
    parents = {child["id"]: n for n in nodes for child in n.get("children", [])}

    def text(value):
        match, = [n for n in nodes if n.get("text") == value]
        assert (match["id"] in displayed) == ("visibility" not in match), match
        return match

    def check_visibility(value, direction):
        expected = dict(kind="offscreen", direction=direction) if direction else None
        assert text(value).get("visibility") == expected, text(value)

    scrolled = step != "initial"
    check_visibility("Top", "above" if scrolled else None)
    check_visibility("Partial", "above" if scrolled else None)
    check_visibility("Clipped", "above" if scrolled else "below")
    check_visibility("Bottom", None if scrolled else "below")
    check_visibility("Tail", None if scrolled else "below")
    label = text("Submit")
    assert label["ext"]["geometry"] == "drawing"
    submit, = [n for n in nodes if n.get("testId") == "submit"]
    assert label in walk([submit]) and "click" in submit["actions"] and submit["id"] in displayed
    assert submit["bounds"]["width"] > label["bounds"]["width"]
    first, second = sorted((edges(n["bounds"]) for n in nodes if n.get("text") == "Duplicate"))
    assert first[2] < second[0]

    rows = [n for n in nodes if n.get("text", "").startswith("Row ")]
    assert len(rows) < 50 and all(n["ext"]["geometry"] == "layout" for n in rows)
    visible = sorted((n for n in rows if "visibility" not in n), key=lambda n: n["bounds"]["y"])
    assert [n["text"] for n in visible] == [f"Row {i + (10 if scrolled else 0)}" for i in range(5)]
    assert {n["id"] for n in rows if n["id"] in displayed} == {n["id"] for n in visible}
    assert any(parents[n["id"]]["ext"]["geometry"] == "children" for n in visible)

    native = text("Native")
    error = compare(edges(native["bounds"]), color_edges(image, "blue"))
    left, top, right, bottom = edges(label["bounds"])
    x1, y1, x2, y2 = color_edges(image, "red")
    assert left <= x1 < x2 <= right and top <= y1 < y2 <= bottom
    if step != "transformed":
        viewport, = [n["bounds"] for n in nodes if n.get("testId") == "viewport"]
        lazy, = [n["bounds"] for n in nodes if n.get("testId") == "lazy"]
        assert abs(text("Partial")["bounds"]["y"] - viewport["y"] - (64 - 198 * scrolled) * scale) <= 1
        assert any(n["bounds"]["height"] == 50 * 48 * scale and
                   abs(n["bounds"]["y"] - lazy["y"] + 480 * scale * scrolled) <= 1 for n in nodes)
        clipped = text("Tail" if scrolled else "Partial")["bounds"]
        left, top, right, bottom = edges(clipped)
        assert top < edges(viewport)[3] < bottom
        compare((left, top, right, edges(viewport)[3]), color_edges(image, "magenta" if scrolled else "lime"))
    else:
        assert native["bounds"]["width"] < 160 * scale and native["bounds"]["height"] > 36 * scale

    result = muse("find", "Clipped", "--exact", *target)
    match, = result["matches"]
    assert match["ref"] == f"@{text('Clipped')['id']}"
    expanded = muse("tree", match["ref"], "--full", "--format", "json", *target)
    assert expanded["tree"] == [text("Clipped")]
    for key in ("snapshotId", "snapshotPath"):
        assert result[key] == expanded[key] == compact[key]
    print(step, geometry, "native error", error, "px", [n["text"] for n in visible], flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    os.environ["SIMCTL_CHILD_LAYOUT_SAMPLE"] = "1"
    with running_app(device, "Mixed") as (bundle, pid), muse_cli() as muse:
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            for step in ("initial", "scrolled", "transformed"):
                if step != "initial":
                    os.kill(pid, signal.SIGUSR1)
                    time.sleep(1)
                verify(muse, ("--app", bundle, "--lock", lock), device, step)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
