import json
import os
import signal
import struct
import subprocess
import time
from pathlib import Path

from session import muse_cli, running_app, wait_app, walk
from startup import BUILD


def screenshot(device, path, screen):
    subprocess.run(["xcrun", "simctl", "io", device, "screenshot", path], check=True)
    png = path.read_bytes()
    width, height = struct.unpack(">II", png[16:24])
    if width < height and screen["rotation"] == 90:
        subprocess.run(["magick", path, "-rotate", "-90", path], check=True)
        width, height = height, width
    assert (width, height) == (screen["width"], screen["height"]), (width, height, screen)
    pixels = subprocess.check_output(["magick", path, "-depth", "8", "rgb:-"])

    def check(rect, color):
        x, y = rect["x"], rect["y"]
        right, bottom = x + rect["width"], y + rect["height"]
        for px in [x - 1, x, right - 1, right]:
            for py in [y - 1, y, bottom - 1, bottom]:
                index = (py * width + px) * 3
                rgb = pixels[index:index + 3]
                matches = tuple(c > 150 for c in rgb) == color
                assert matches == (x <= px < right and y <= py < bottom), (rect, px, py, rgb, path)

    return check


def check_ref(muse, target, snapshot, node, visibility):
    result = muse("find", "--id", node["testId"], *target)
    match, = result["matches"]
    ref = match["ref"]
    assert ref == f"@{node['id']}" and match.get("visibility") == visibility, match
    compact = muse("tree", ref, "--format", "json", *target)
    assert compact["tree"][0]["id"] == node["id"], compact
    full = muse("tree", ref, "--full", "--format", "json", *target)
    assert full["tree"] == [node], full
    for response in (result, compact, full):
        for key in ("snapshotId", "snapshotPath"):
            assert response[key] == snapshot[key], response


def verify(muse, target, device, step):
    compact = muse("tree", "--format", "json", *target)
    full = json.loads(Path(compact["snapshotPath"]).read_text())
    assert full["snapshotId"] == compact["snapshotId"] and full["screen"] == compact["screen"]
    folder = BUILD / "geometry" / device
    folder.mkdir(exist_ok=True)
    (folder / f"{step}.json").write_text(json.dumps(full, ensure_ascii=False))
    screen = full["screen"]
    nodes = {n["testId"]: n for n in walk(full["tree"]) if "testId" in n}
    displayed = {n["testId"]: n for n in walk(compact["tree"]) if "testId" in n}
    counts = compact["counters"][f"@{nodes['viewport']['id']}"]
    print(step, screen, counts, nodes["table"]["value"], flush=True)
    scale = screen["scale"]
    assert screen["unit"] == "px" and scale > 1, screen
    rotated = step == "landscape"
    assert screen["rotation"] == (90 if rotated else 0), screen
    assert (screen["width"] > screen["height"]) == rotated, screen
    origin_x, origin_y = (72 * scale, screen["height"] - (32 + 272) * scale) if rotated else (32 * scale, 72 * scale)
    assert screen["windowOrigin"] == {"x": origin_x, "y": origin_y}, screen
    check_pixels = screenshot(device, folder / f"{step}.png", screen)

    def bounds(x, y, width, height):
        return dict(x=origin_x + x * scale, y=origin_y + y * scale, width=width * scale, height=height * scale)

    scrolled = step != "initial"
    offset = 60 if scrolled else 0
    assert nodes["offset"]["bounds"] == (bounds(0, 0, 248, 272) if rotated else bounds(0, 0, 272, 248))
    assert nodes["viewport"]["bounds"] == bounds(32, 8, 200, 80)
    assert nodes["transformed"]["bounds"] == bounds(157, 94, 16, 60)
    assert nodes["partial"]["bounds"] == bounds(42, 108, 90, 40)
    assert nodes["marker"]["bounds"] == bounds(40, 60 - offset, 44, 24)
    assert nodes["visible"]["bounds"] == bounds(112, 72 - offset, 64, 16)
    check_pixels(nodes["transformed"]["bounds"], (False, False, True))
    check_pixels(bounds(52, 114, 60, 20), (False, True, True))
    check_pixels(bounds(40, 8, 44, 16) if scrolled else nodes["marker"]["bounds"], (True, False, False))
    check_pixels(nodes["visible"]["bounds"], (True, True, False))

    for name in ["transformed", "partial", "marker", "visible"]:
        assert "visibility" not in nodes[name] and displayed[name] == nodes[name], nodes[name]
    assert "folded" not in displayed and counts["folded"] >= 1, counts
    for name in ["hidden", "hiddenChild", "transparent"]:
        assert nodes[name]["visibility"] == {"kind": "hidden"} and name not in displayed, nodes[name]
    directions = dict(above="above", left="left", right="right", outside="right",
                      outerClip="right", innerClip="above")
    if scrolled:
        assert "below" in displayed and "visibility" not in nodes["below"]
    else:
        directions["below"] = "below"
    for name, direction in directions.items():
        assert nodes[name]["visibility"] == dict(kind="offscreen", direction=direction), nodes[name]
        assert name not in displayed
    for direction, count in dict(above=1, left=1, right=2, below=int(not scrolled)).items():
        assert counts.get(direction, 0) == count, counts
    assert counts["hidden"] >= 2, counts

    reused, requests = nodes["table"]["value"].split(" ", 1)
    expected = [0, 1, 10, 11, 20, 21] if scrolled else [0, 1]
    assert sorted(json.loads(requests)) == expected and (int(reused) > 0) == scrolled, (reused, requests)
    assert {f"item-{i}" for i in expected[-2:]} <= nodes.keys()
    assert all(int(key[5:]) in expected for key in nodes if key.startswith("item-"))
    if step == "initial":
        for name, visibility in [("hiddenChild", "hidden"), ("outside", "offscreen(right)"), ("folded", None)]:
            check_ref(muse, target, compact, nodes[name], visibility)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse, running_app(device, "Geometry") as (bundle, pid):
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            for step in ("initial", "scrolled", "landscape"):
                if step != "initial":
                    os.kill(pid, signal.SIGUSR1)
                    time.sleep(1)
                verify(muse, ("--app", bundle, "--lock", lock), device, step)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
