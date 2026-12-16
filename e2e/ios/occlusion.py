import json
import os
import signal
import time
from pathlib import Path

from session import muse_cli, parse_snapshot, running_app, wait_app, walk
from startup import BUILD


def verify(muse, target, device, step):
    yaml = None
    if step == "initial":
        yaml = muse("tree", "--format", "yaml", *target)
        snapshot = parse_snapshot(yaml)
        assert not any(key in yaml for key in ("bounds", "tested", "remaining", "occlusion"))
    else:
        snapshot = muse("tree", "--format", "json", *target)
    full = json.loads(Path(snapshot["snapshotPath"]).read_text())
    folder = BUILD / "occlusion" / device
    folder.mkdir(exist_ok=True)
    (folder / f"{step}.json").write_text(json.dumps(full, ensure_ascii=False))
    assert snapshot["snapshotId"] == full["snapshotId"]
    scale = full["screen"]["scale"]
    assert full["screen"]["unit"] == "px" and scale > 1
    nodes = {n["id"]: n for n in walk(full["tree"])}
    tagged = {n["testId"]: n for n in nodes.values() if "testId" in n}
    text = {n["text"]: n for n in nodes.values() if n.get("text")}
    if yaml is None:
        assert snapshot["screen"] == full["screen"]
        for n in walk(snapshot["tree"]):
            assert n.get("ext") == nodes[n["id"]].get("ext")

    def evidence(n):
        return n.get("ext", {}).get("occlusion")

    def check(n, source, names, remaining):
        ext = evidence(n)
        assert ext and ext["coverage"] == ("partial" if remaining else "full"), (n["id"], ext)
        assert {nodes[b["byId"]].get("testId") for b in ext["blockers"]} == set(names), ext
        assert all(b["source"] == source for b in ext["blockers"]), ext
        tested = ext["tested"]
        expected = [dict(x=tested["x"] + x * scale, y=tested["y"] + y * scale,
                         width=w * scale, height=h * scale) for x, y, w, h in remaining]
        assert ext["remaining"] == expected, (ext, expected)

    for node in nodes.values():
        ext = evidence(node)
        if not ext:
            assert node.get("visibility", {}).get("kind") != "blocked"
            continue
        for blocker in ext["blockers"]:
            actual = nodes[blocker["byId"]]
            assert blocker["inferred"] and actual["simpleName"] == blocker["byName"]
            assert actual is not node
        if ext["remaining"]:
            assert "visibility" not in node and ext["coverage"] == "partial"
        else:
            first = ext["blockers"][0]
            assert node["visibility"] == dict(kind="blocked", byId=first["byId"],
                                              byName=first["byName"], inferred=True)

    for name in ("save", "base", "lower", "through", "pass", "center", "thin", "union", "hole", "clipped"):
        assert tagged[name]["actions"] == ["click"], name
    if step == "modal":
        for name in ("save", "center", "base", "input", "delayed", "inner"):
            check(tagged[name], "windowHitTest", ["modal"], [])
    else:
        assert tagged["save"]["bounds"] == dict(x=72 * scale, y=88 * scale, width=240 * scale, height=40 * scale)
        middle = [(0, 0, 80, 40), (160, 0, 80, 40)]
        check(tagged["save"], "windowHitTest", ["clear"], middle)
        assert not tagged["clear"]["actions"]
        for lower, upper in (("base", "top"), ("lower", "raised"), ("narrow", "front"), ("clipped", "mask")):
            check(tagged[lower], "swiftuiStack", [upper], [])
        for name in ("delayed", "inner"):
            button = tagged[name]
            assert button["actions"] == ["click"]
            ext = evidence(button)
            assert ext and ext["coverage"] == "full" and not ext["remaining"], button
            # iOS 16 exposes the covering SwiftUI drawing surface to UIKit hit testing.
            if ext["blockers"][0]["source"] == "windowHitTest":
                blockers = [nodes[b["byId"]] for b in ext["blockers"]]
                assert all(b["source"] == "windowHitTest" for b in ext["blockers"])
                assert all(b["origin"] == "uikit" for b in blockers)
                assert any(b["bounds"] == tagged["cover"]["bounds"] for b in blockers), ext
            else:
                check(button, "swiftuiStack", ["cover"], [])
        check(tagged["center"], "swiftuiStack", ["middle"], middle)
        edge, = [n for n in nodes.values() if "click" in n["actions"] and text["Edge"] in walk([n])]
        check(edge, "swiftuiStack", [None], [(0, 0, 168, 40)])
        assert text["Side"] in walk([nodes[evidence(edge)["blockers"][0]["byId"]]])
        check(tagged["thin"], "swiftuiStack", ["strip"], [(0, 0, 6, 40), (234, 0, 6, 40)])
        check(tagged["union"], "swiftuiStack", [None], [])
        check(tagged["hole"], "swiftuiStack", [None], [(60, 10, 120, 20)])
        for name, labels in (("union", {"Left", "Right"}), ("hole", {"North", "West", "East", "South"})):
            blockers = evidence(tagged[name])["blockers"]
            assert len(blockers) == len(labels)
            assert {n["text"] for b in blockers for n in walk([nodes[b["byId"]]]) if "text" in n} == labels
        assert tagged["narrow"]["bounds"]["width"] == 240 * scale
        assert evidence(tagged["narrow"])["tested"]["width"] == 60 * scale
        assert text["Narrow"]["bounds"]["width"] < 60 * scale
        assert evidence(tagged["clipped"])["tested"]["width"] == 120 * scale
        assert tagged["through"]["ext"]["allowsHitTesting"] is False
        assert not evidence(tagged["pass"]) and not evidence(tagged["through"])
        assert text["Search here"]["ext"]["placeholder"] and not evidence(text["Search here"])
        check(text["Behind"], "swiftuiStack", ["input"], [])
        if yaml:
            line, = [line for line in yaml.splitlines() if 'id="base"' in line]
            assert f'click, blocked? by @{tagged["top"]["id"]}' in line, line
            assert "blocked" not in next(line for line in yaml.splitlines() if 'id="center"' in line)
    result = muse("find", "--id", "center", *target)
    match, = result["matches"]
    assert match["ref"] == f'@{tagged["center"]["id"]}' and result["snapshotId"] == full["snapshotId"]
    blocker = evidence(tagged["center"])["blockers"][0]["byId"]
    for node in (tagged["center"], nodes[blocker]):
        expanded = muse("tree", f'@{node["id"]}', "--full", "--format", "json", *target)
        assert expanded["tree"] == [node]
        for key in ("snapshotId", "snapshotPath"):
            assert expanded[key] == result[key] == snapshot[key]
    print(device, step, len(nodes), "nodes", sum(bool(evidence(n)) for n in nodes.values()),
          "occlusions", match["ref"], "by", blocker, flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with running_app(device, "Occlusion") as (bundle, pid), muse_cli() as muse:
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            for step in ("initial", "modal", "restored"):
                if step != "initial":
                    os.kill(pid, signal.SIGUSR1)
                    time.sleep(0.5)
                verify(muse, ("--app", bundle, "--lock", lock), device, step)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
