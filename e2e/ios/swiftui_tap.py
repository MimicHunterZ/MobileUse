import os
import time
from pathlib import Path

from interactions import collect, swiftui_click_targets
from session import muse_cli, running_app, wait_app, walk
from startup import BUILD, output


def verify(muse, device, bundle, pid, target, snapshot, scene):
    container = output("xcrun", "simctl", "get_app_container", device, bundle, "data")
    file = Path(container) / "tmp" / f"callbacks-{pid}"
    file.unlink(missing_ok=True)
    nodes = list(walk(snapshot["tree"]))
    tagged = {n["testId"]: n for n in nodes if n.get("testId")}
    events = []

    def tap(node, expected, dx=None, *, duration=None):
        ref = f"@{node['id']}"
        if dx is None:
            args = ("tap", ref) if duration is None else ("longpress", ref, "--duration", str(duration))
            result = muse(*args, *target)
            assert result["target"] == ref and result["snapshotId"] == snapshot["snapshotId"]
        else:
            box = node["bounds"]
            x, y = box["x"] + round(dx * box["width"]), box["y"] + box["height"] // 2
            result = muse("tap", f"{x},{y}", *target)
            assert result["point"] == dict(x=x, y=y)
        assert result["via"] == "indigo" and result["delivery"] == "sent"
        if expected is None:
            time.sleep(.55)
            expected = []
        else:
            expected = expected.split("、")
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            actual = file.read_text().split("、") if file.exists() else []
            if len(actual) >= len(events) + len(expected):
                break
            time.sleep(.02)
        added = actual[len(events):]
        print(device, scene, result, added, flush=True)
        assert actual[:len(events)] == events and sorted(added) == sorted(expected), (node["id"], expected, actual)
        events.extend(added)
        return result["point"]

    if scene == "overlay":
        tap(tagged["a29-under"], "上层按钮")
    if scene == "layers":
        shared = next(n for n in nodes if n.get("ext", {}).get("geometry") == "shared"
                      and not n["ext"].get("touch"))
        error = muse("tap", f"@{shared['id']}", *target, exit_code=6)
        assert error["code"] == "UNSUPPORTED" and error["data"]["delivery"] == "not_sent"
        for key, name in [("lowered", "先声明"), ("pass-base", "穿透底层"), ("wide", "左侧按钮"),
                          ("edge", "右侧按钮"), ("decoration-base", "装饰下方")]:
            tap(tagged[key], name)
        tap(next(n for n in nodes if n.get("text") == "左侧按钮"), "左侧按钮")
    if scene == "regions":
        buttons = {next(child["text"] for child in walk([n]) if child.get("text")): n
                   for n in swiftui_click_targets(snapshot["tree"])}
        for name in ("中央下方", "边缘下方", "孔洞下方", "窄条下方", "圆形下方"):
            tap(buttons[name], name)
        tap(buttons["联合下方"], "右半")
        for name, dx, expected in [
            ("中央下方", .5, "中央"), ("边缘下方", .9, "边缘"), ("联合下方", .25, "左半"),
            ("联合下方", .75, "右半"), ("孔洞下方", .125, "左"), ("圆形下方", .5, "圆心"),
            ("窄条下方", 3/240, "窄条下方"), ("窄条下方", 237/240, "窄条下方")
        ]:
            tap(buttons[name], expected, dx)
    if scene == "shapes":
        for name in ("菱形", "奇偶环", "非零环", "曲线", "裁剪"):
            tap(tagged[name + "-shape"], name + "上层")
            tap(tagged[name + "-base"], name + "底层")
        tap(tagged["奇偶环-shape"], "奇偶环底层", .5)
        tap(tagged["非零环-shape"], "非零环上层", .5)
    if scene in ("gestures", "mixed"):
        legacy = output(
            "xcrun", "simctl", "getenv", device, "SIMULATOR_RUNTIME_VERSION").startswith("16.")
    if scene == "gestures":
        for key, expected in [("priority", "父优先"), ("simultaneous", "子点击、父同时"), ("exclusive", "单击")]:
            buttons = swiftui_click_targets([tagged[key]])
            tap(buttons[-1], expected)
        press, = [n for n in walk([tagged["press"]]) if "longClick" in n["actions"]]
        short = None if legacy else "轻点"
        point = tap(press, short)
        assert tap(press, "长按", duration=800) == point
        assert tap(press, short, duration=160) == point
    if scene == "mixed":
        def inside(key, point):
            box = tagged[key]["bounds"]
            return all(box[a] <= point[a] < box[a] + box[b] for a, b in (("x", "width"), ("y", "height")))

        inner = tap(tagged["inner"], "outer、inner" if legacy else "inner")
        assert inside("inner", inner) and not inside("star", inner)
        assert inside("star", tap(tagged["star"], "outer" if legacy else "star"))
        outer = tap(tagged["outer"], "outer、inner" if legacy else "inner")
        assert inside("outer", outer) and not inside("inner", outer) and not inside("star", outer)
    wait_app(muse, device, bundle, pid)
    assert file.read_text().split("、") == events
    file.unlink()


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    folder = BUILD / "swiftui-tap" / device
    folder.mkdir(parents=True, exist_ok=True)
    with running_app(device, "Mixed") as (bundle, pid), muse_cli() as muse:
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            target = ("--app", bundle, "--lock", lock)
            snapshot = muse("tree", "--format", "json", "--full", *target)
            verify(muse, device, bundle, pid, target, snapshot, "mixed")
        finally:
            muse("unlock", "--lock", lock)
    collect(device, folder, verify)


if __name__ == "__main__":
    main()
