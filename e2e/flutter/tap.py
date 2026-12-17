import json
import os
import time
from contextlib import contextmanager
from pathlib import Path

from ios import APP, BUNDLE, HERE, Scene, ensure_built, expand_node, muse_cli_with_env, output, running_scene, walk

ANDROID_APP = "dev.mobileuse.snapshot_demo"


@contextmanager
def android_scene(device, scene):
    adb = ("adb", "-s", device, "shell")
    output(*adb, "am", "start", "-S", "-W", "-n", ANDROID_APP + "/.MainActivity", "--es", "scene", scene)
    try:
        yield int(output(*adb, "pidof", ANDROID_APP))
    finally:
        output(*adb, "am", "force-stop", ANDROID_APP)


def verify(run, name, read, via):
    mixed = name.startswith("mixed-") and name != "mixed-reverse"
    _, view, full = run.capture(None, mounts=2 if name == "dual" else int(mixed))
    nodes = list(walk(full["tree"]))

    def tagged(key):
        node, = [n for n in nodes if n.get("testId") == key]
        return node

    def text(label):
        node, = [n for n in nodes if n.get("text") == label]
        return node

    def tap(node):
        ref = f"@{node['id']}"
        result = run.muse("tap", ref, *run.target)
        assert result["target"] == ref and result["snapshotId"] == view["snapshotId"]
        assert result["via"] == via and result["delivery"] == "sent"
        print(name, ref, result["point"], flush=True)
        return result["point"]

    def frozen(node):
        assert expand_node(run.muse, run.target, node["id"], view) == node
        assert json.loads(Path(view["snapshotPath"]).read_text()) == full

    if name.startswith("mixed-"):
        events = []

        def check(target, expected, point=None):
            if point is None:
                actual = tap(target)
            else:
                x, y = point
                actual = run.muse("tap", f"{x},{y}", *run.target)["point"]
                assert actual == dict(x=x, y=y)
            deadline = time.monotonic() + 3
            while True:
                try:
                    received = read().splitlines()
                except FileNotFoundError:
                    received = []
                if len(received) > len(events) or time.monotonic() >= deadline:
                    break
                time.sleep(.05)
            ids = set(target.get("ext", {}).get("touch", {}).get("blockerIds", []))
            ids.update(b["byId"] for b in target.get("ext", {}).get("occlusion", {}).get("blockers", []))
            print(name, view["snapshotId"], target["id"], target["bounds"],
                  {n["id"]: (n["simpleName"], n["bounds"]) for n in nodes if n["id"] in ids}, actual, received[len(events):])
            events.append(expected)
            assert received == events, (name, received, events)

        if name == "mixed-reverse":
            target = tagged("target")
            box = target["bounds"]
            y = box["y"] + box["height"] // 2
            check(target, "cover", (box["x"] + box["width"] // 2, y))
            check(target, "D", (box["x"] + round(box["width"] * .3), y))
            check(target, "D")
            if via == "adb":
                shields = [n for n in nodes if n.get("text") in ("side", "cover")]
                assert len(shields) == 3
                assert set(target["ext"]["touch"]["blockerIds"]) == {n["id"] for n in shields}
            frozen(target)
            return

        key = "A" if name == "mixed-A" else "B"
        target = text(key)
        mount, = [n for n in nodes if n.get("ext", {}).get("platformViewId") == 0]
        box = mount["bounds"]
        scale = full["screen"]["scale"] * (0.8 if key == "A" else 1)
        assert abs(box["width"] - 360 * scale) <= 1, box
        y = box["y"] + round((80 if key == "A" else 200) * scale)
        controls = [(90, "cover" if name == "mixed-full" else key), (300, key if name == "mixed-pass" else "cover")]
        expected = {tagged("cover")["id"]} if name != "mixed-pass" else set()
        if name == "mixed-layers":
            controls = [(20, "B"), (90, "cover"), (180, "top")]
            expected.add(tagged("top")["id"])
        for local_x, callback in controls:
            check(target, callback, (box["x"] + round(local_x * scale), y))
        for label in "ABC":
            button = text(label)
            check(button, "cover" if name == "mixed-full" and label == "B" else label)
            blockers = button.get("ext", {}).get("touch", {}).get("blockerIds", [])
            assert set(blockers) == (expected if label == key else set()), button
            if label != key or name == "mixed-pass":
                assert button.get("visibility", {}).get("kind") != "blocked", button
        frozen(target)
        if name == "mixed-B":
            tap(text("Shift"))
            _, view, full = run.capture(None)
            nodes = list(walk(full["tree"]))
            moved = text("B")
            assert moved["bounds"]["y"] < target["bounds"]["y"]
            check(moved, "B")
            assert moved["ext"]["touch"]["blockerIds"] == [tagged("cover")["id"]]
            frozen(moved)
        assert read().splitlines() == events
    elif name == "tap":
        for key in ("quarter", "under-partial", "under-navigation", "under-loading", "clipped", "row-0"):
            tap(tagged(key))
        frozen(tagged("row-0"))
        events = read().splitlines()
        assert events[:5] == ["quarter", "under-partial", "navigation", "loading", "clipped"], events
        before, after = [line.split() for line in events[5:]]
        assert before[0] == "row-0" and after[0] == "row-1" and before[1] != after[1], events
        _, _, fresh = run.capture(None)
        assert any(n.get("testId") == "row-1" for n in walk(fresh["tree"]))
    elif name == "capabilities":
        for node in (tagged("card"), text("外层详情"), text("独立收藏"), tagged("merged")):
            tap(node)
        frozen(tagged("card"))
        events = read().splitlines()
        assert events == ["detail", "detail", "favorite", "merged"], events
    elif name == "scaled":
        assert tap(tagged("thin"))["x"] == 81
        frozen(tagged("thin"))
        events = read().splitlines()
        assert events == ["thin"], events
    elif name == "remount":
        tap(text("Remount"))
        error = run.muse("tree", "--format", "json", *run.target, exit_code=7)
        assert error["code"] == "TIMEOUT" and "host changed" in error["message"], error
        _, _, recovered = run.capture(None)
        assert any(n.get("text") == "Remount" for n in walk(recovered["tree"]))
        print("Late reply rejected after reattaching the same host", flush=True)
        return
    elif name == "rotate":
        for rotations in ((90, 270), (0,)):
            tap(tagged("rotate"))
            deadline = time.monotonic() + 10
            while True:
                _, view, full = run.capture(None)
                nodes = list(walk(full["tree"]))
                button = tagged("rotate")
                box = button["bounds"]
                screen = full["screen"]
                if (screen["rotation"] in rotations and not button.get("visibility")
                        and abs(box["x"] + box["width"] / 2 - screen["width"] / 2) <= 1):
                    break
                assert time.monotonic() < deadline, full["screen"]
                time.sleep(.1)
        events = read().splitlines()
        assert events == ["portrait", "landscape"], events
    elif name == "dual":
        def hosts(expected):
            result = sorted([n for n in nodes if n["simpleName"] == "FlutterView"], key=lambda n: n["bounds"]["y"])
            assert len(result) == len(expected)
            for host, engine in zip(result, expected):
                children = list(walk([host]))
                assert any(n.get("text") == "dual-" + engine for n in children)
                mount, = [n for n in children if n.get("ext", {}).get("platformViewId") == 0]
                shield, = [n for n in children if n.get("testId") == "dual-cover"]
                native, = mount["children"]
                assert native["ext"]["touch"]["blockerIds"] == [shield["id"]], (engine, native, shield)
            return result

        def marker(host):
            node, = [n for n in walk([host]) if n.get("testId") == "marker"]
            return node

        a, b = hosts("AB")
        tap(marker(a))
        tap(marker(b))
        scale = full["screen"]["scale"]
        x, y = (260, 280) if via == "adb" else (round(100 * scale), round(105 * scale))
        for host in (a, b):
            box = host["bounds"]
            point = dict(x=x + box["x"], y=y + box["y"])
            result = run.muse("tap", f'{point["x"]},{point["y"]}', *run.target)
            assert result["point"] == point and result["delivery"] == "sent"
            print(name, point)
        tap(text("dual-A"))
        frozen(text("dual-B"))
        tap(marker(a))
        old = view
        _, view, full = run.capture(None, mounts=2)
        nodes = list(walk(full["tree"]))
        assert view["snapshotId"] != old["snapshotId"]
        _, c = hosts("AC")
        error = run.muse("tap", f"@{marker(b)['id']}", *run.target, exit_code=3)
        assert error["code"] == "STALE_REF" and error["data"]["delivery"] == "not_sent", error
        tap(marker(c))
        frozen(marker(c))
        events = read().splitlines()
        downs = [line.split() for line in events if " " in line]
        assert [e[0] for e in downs] == ["dual-" + engine for engine in "ABABAAC"], events
        assert [line for line in events if " " not in line] == ["dual-A", "dual-B", "dual-A", "dual-C"], events
        for entry in (downs[0], downs[1], downs[-1]):
            assert entry[1:3] == ["0", "1"], entry
        for entry in downs[2:4]:
            assert abs(float(entry[3]) * scale - x) < 1 and abs(float(entry[4]) * scale - y) < 1, entry
    print(name, events, flush=True)


def run_scenes(scenes, check):
    device = os.getenv("MUSE_E2E_DEVICE")
    if device:
        bundle, launch, via = ANDROID_APP, android_scene, "adb"
        output("adb", "-s", device, "install", "-r", HERE / "build/snapshot_demo/build/app/outputs/flutter-apk/app-debug.apk")
    else:
        device = os.environ["MUSE_IOS_SIMULATOR"]
        bundle, launch, via = BUNDLE, running_scene, "indigo"
        ensure_built()
        output("xcrun", "simctl", "install", device, APP)
        folder = Path(output("xcrun", "simctl", "get_app_container", device, bundle, "data")) / "tmp"
    with muse_cli_with_env() as muse:
        lock = muse("lock", "-d", device)["lockId"]
        try:
            for name in scenes:
                with launch(device, name) as pid:
                    deadline = time.monotonic() + 30
                    while not any(a["appId"] == bundle and a["pid"] == pid for a in muse("apps", "-d", device)["apps"]):
                        assert time.monotonic() < deadline
                        time.sleep(.2)
                    run = Scene(muse, ("--app", bundle, "--lock", lock), device, pid, None)

                    if via == "adb" and (name.startswith("mixed-") or name == "longpress"):
                        output("adb", "-s", device, "shell", "run-as", bundle, "touch", f"code_cache/taps-{pid}")

                    def read():
                        if via == "adb":
                            return output("adb", "-s", device, "shell", "run-as", bundle, "cat", f"code_cache/taps-{pid}")
                        return (folder / f"taps-{pid}").read_text()

                    check(run, name, read, via)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    scenes = ["mixed-layers", "mixed-B", "mixed-A", "mixed-full", "mixed-pass", "mixed-reverse"]
    scenes += ["remount", "tap", "capabilities", "dual", "scaled" if os.getenv("MUSE_E2E_DEVICE") else "rotate"]
    run_scenes(scenes, verify)
