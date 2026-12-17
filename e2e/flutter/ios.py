from __future__ import annotations

import base64
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import dataclass
from functools import partial
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "ios"))

from session import CLI, check_json_snapshot, output, parse_snapshot, raw_tree_output, wait_app, walk  # noqa: E402

PM = os.environ.get("MUSE_IOS_FLUTTER_PM", "spm")
if PM not in ("spm", "cocoapods"):
    raise ValueError(f"Invalid MUSE_IOS_FLUTTER_PM: {PM}")
if PM == "cocoapods":
    LINKAGE = os.environ.get("MUSE_IOS_COCOAPODS_LINKAGE", "dynamic")
    if LINKAGE not in ("static", "dynamic"):
        raise ValueError(f"Invalid MUSE_IOS_COCOAPODS_LINKAGE: {LINKAGE}")
    BUNDLE = "dev.mobileuse.iosSnapshotDemoCocoapods"
    APP = HERE / f"build/{LINKAGE}/ios_snapshot_demo_cocoapods/build/ios/iphonesimulator/Runner.app"
else:
    BUNDLE = "dev.mobileuse.iosSnapshotDemo"
    APP = HERE / "build/ios_snapshot_demo/build/ios/iphonesimulator/Runner.app"


def ensure_built():
    if os.environ.get("MUSE_SKIP_FLUTTER_IOS_BUILD") != "1" or not APP.exists():
        subprocess.check_call(["bash", str(HERE / "build-ios.sh")])
    assert APP.exists(), APP
    if PM == "cocoapods":
        binaries = [APP / "Runner", *APP.glob("Runner.debug.dylib")]
        libraries = output("xcrun", "otool", "-L", *map(str, binaries))
        linked = "mobileuse_flutter.framework/mobileuse_flutter" in libraries
        framework = APP / "Frameworks/mobileuse_flutter.framework"
        embedded = framework.is_dir()
        if linked != (LINKAGE == "dynamic") or embedded != linked:
            raise RuntimeError(f"Expected {LINKAGE} CocoaPods linkage, linked={linked}, embedded={embedded}")
        plugin_binaries = [framework / "mobileuse_flutter"] if linked else binaries
        symbols = output("xcrun", "nm", "-gU", *map(str, plugin_binaries))
        for name in ("PodsDummy_mobileuse_flutter", "MobileUsePlugin"):
            if not re.search(rf" _OBJC_CLASS_\$_{name}$", symbols, re.MULTILINE):
                raise RuntimeError(f"Missing CocoaPods {LINKAGE} plugin symbol: {name}")
        print(f"CocoaPods {LINKAGE} linkage verified", flush=True)


@contextmanager
def running_scene(device, scene):
    env = os.environ.copy()
    env["SIMCTL_CHILD_MOBILEUSE_SCENE"] = scene
    launch = subprocess.check_output(
        ["xcrun", "simctl", "launch", "--terminate-running-process", device, BUNDLE],
        env=env,
        text=True,
    ).strip()
    try:
        app_id, pid = launch.rsplit(": ", 1)
        assert app_id == BUNDLE, launch
        yield int(pid)
    finally:
        subprocess.run(
            ["xcrun", "simctl", "terminate", device, BUNDLE],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def capture_screenshot_base64(device):
    with tempfile.NamedTemporaryFile(suffix=".png", dir="/tmp", delete=False) as tmp:
        path = Path(tmp.name)
    try:
        subprocess.check_call(
            ["xcrun", "simctl", "io", device, "screenshot", str(path)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return base64.b64encode(path.read_bytes()).decode("ascii")
    finally:
        path.unlink(missing_ok=True)


@dataclass
class Scene:
    muse: Callable
    target: tuple
    device: str
    pid: int
    recorder: dict | None

    def record(self, key, yaml, full, evidence=None):
        measure = key in ("hybrid", "dual", "rebuilt")
        if self.recorder is None and not measure:
            return
        entry = {"yaml": yaml, "full": full, "png": capture_screenshot_base64(self.device)}
        if measure:
            measurements = subprocess.check_output(
                ["node", str(HERE / "pixels.mjs")],
                input=json.dumps({"key": key, "full": full, "png": entry["png"]}),
                text=True,
            )
            entry["measurements"] = json.loads(measurements)
            print(f"{key}: engine ownership and {len(entry['measurements'])} pixel bounds verified", flush=True)
        if evidence is not None:
            entry["evidence"] = evidence
        if self.recorder is not None:
            self.recorder[key] = entry

    def capture(self, key, evidence=None, *, mounts=0):
        deadline = time.monotonic() + 25.0
        while True:
            result = self.muse.raw("tree", "--format", "yaml", *self.target)
            if result.returncode == 0:
                view = parse_snapshot(result.stdout)
                full = json.loads(Path(view["snapshotPath"]).read_text())
                if mounts and sum(n.get("ext", {}).get("platformViewId") == 0 for n in walk(full["tree"])) < mounts:
                    if time.monotonic() >= deadline:
                        raise AssertionError(f"Expected {mounts} mounted platform views")
                    time.sleep(.1)
                    continue
                if key is not None:
                    self.record(key, result.stdout, full, evidence)
                return result.stdout, view, full
            body = json.loads(result.stdout)
            err = body.get("error", {})
            if err.get("code") != "NOT_FOUND" or "Flutter snapshot channel not ready" not in err.get("message", ""):
                raise AssertionError(("Unexpected tree error", result.returncode, body))
            if time.monotonic() >= deadline:
                raise AssertionError(("Flutter channel never became ready", body))
            time.sleep(0.3)


@contextmanager
def locked_scene(muse, device, pid, recorder):
    wait_app(muse, device, BUNDLE, pid)
    lock = muse("lock", "-d", device)["lockId"]
    try:
        yield Scene(muse, ("--app", BUNDLE, "--lock", lock), device, pid, recorder)
    finally:
        muse("unlock", "--lock", lock)


@contextmanager
def muse_cli_with_env():
    with tempfile.TemporaryDirectory(prefix="muse-ios-flutter-", dir="/tmp") as home:
        env = dict(os.environ, MUSE_HOME=home)
        for key in ("MUSE_DEVICE", "MUSE_APP", "MUSE_LOCK"):
            env.pop(key, None)

        def raw(*args):
            return subprocess.run(["node", str(CLI), *args], env=env, stdout=subprocess.PIPE, text=True)

        def muse(*args, exit_code=0):
            result = raw(*args)
            assert result.returncode == exit_code, (args, result.returncode, result.stdout)
            if exit_code == 0 and raw_tree_output(args):
                return result.stdout
            body = json.loads(result.stdout)
            assert body["ok"] == (exit_code == 0), body
            if body["ok"]:
                check_json_snapshot(args, result.stdout)
            return body["data"] if body["ok"] else body["error"]

        muse.raw = raw
        muse.start = lambda *args: subprocess.Popen(["node", str(CLI), *args], env=env, stdout=subprocess.PIPE, text=True)
        try:
            yield muse
        finally:
            muse("daemon", "stop")


def assert_ids_and_refs(full):
    nodes = list(walk(full["tree"]))
    pages = list(walk(full.get("pages", [])))
    node_ids = {n["id"] for n in nodes}
    all_ids = [n["id"] for n in nodes + pages]
    assert len(all_ids) == len(set(all_ids)), "Duplicate node/page ids"
    for page in pages:
        if "rootId" in page:
            assert page["rootId"] in node_ids, page
    for node in nodes:
        vis = node.get("visibility") or {}
        if vis.get("kind") == "blocked":
            assert vis["byId"] in node_ids, (node["id"], vis)
        occ = (node.get("ext") or {}).get("occlusion")
        if occ:
            for blocker in occ.get("blockers", []):
                assert blocker["byId"] in node_ids, (node["id"], blocker)
    return nodes


def expand_node(muse, target, node_id, view):
    expanded = muse("tree", f"@{node_id}", "--full", "--format", "json", *target)
    assert expanded["snapshotId"] == view["snapshotId"]
    assert expanded["snapshotPath"] == view["snapshotPath"]
    assert expanded["tree"][0]["id"] == node_id
    return expanded["tree"][0]


def verify_groups(run):
    yaml, view, full = run.capture("groups")
    nodes = assert_ids_and_refs(full)
    assert len(re.findall(r"ProductCard @", yaml)) == 2, yaml
    assert re.search(r"\+\d+ folded", yaml), yaml
    cards = [n for n in nodes if n.get("simpleName") == "ProductCard"]
    assert len(cards) == 2
    for idx, card in enumerate(cards):
        sub = list(walk([card]))
        texts = [n["text"] for n in sub if n.get("text")]
        assert texts == ["键盘" if idx == 0 else "鼠标", "¥299", "加入购物车", "详情", "收藏"], texts
        clickables = [n["simpleName"] for n in sub if "click" in n["actions"]]
        assert clickables == ["ElevatedButton", "GestureDetector", "TextButton"], clickables
    hidden_node, = [n for n in nodes if n.get("text") == "保留隐藏内容"]
    assert (hidden_node.get("visibility") or {}).get("kind") == "hidden"
    assert "InkWell" not in yaml
    ink = [n for n in nodes if n.get("simpleName") == "InkWell"][0]
    found = run.muse("find", "--class", "InkWell", *run.target)
    assert found["snapshotId"] == view["snapshotId"] and found["snapshotPath"] == view["snapshotPath"]
    assert found["matches"][0]["ref"] == f"@{ink['id']}"
    assert expand_node(run.muse, run.target, ink["id"], view)["simpleName"] == "InkWell"
    print("groups OK:", len(nodes), "nodes", flush=True)


def verify_form(run):
    def check_fields(yaml, full, focused=None):
        nodes = assert_ids_and_refs(full)
        fields = [n for n in nodes if n.get("simpleName") == "TextField"]
        assert [f.get("hint") for f in fields] == ["邮箱", "姓名", "只读", "停用"], fields
        for field in fields:
            hint = field["hint"]
            editable = hint in ("邮箱", "姓名")
            disabled = hint == "停用"
            line = next(l for l in yaml.splitlines() if f"TextField @{field['id']} " in l)
            assert field["state"]["enabled"] is (not disabled), field
            assert field["state"].get("focused", False) is (hint == focused), (hint, focused, field)
            assert ("setText" in field["actions"]) is editable, field
            assert f'hint="{hint}"' in line
            assert ("disabled" in line) is disabled
            assert ("focused" in line) is (hint == focused)
            assert ("setText" in line) is editable
        return nodes

    yaml, view, full = run.capture("form")
    nodes = check_fields(yaml, full, None)
    assert full["screen"]["unit"] == "px" and "truncated" not in full
    flutter_nodes = [n for n in nodes if n["origin"] == "flutter"]
    assert len(flutter_nodes) > 30, len(flutter_nodes)
    assert re.search(r"OutlinedButton @\d+ \[disabled[^\n]*\n +.*Text @.*\"禁用\"", yaml), yaml
    disabled_btn = [n for n in nodes if n.get("simpleName") == "OutlinedButton"][0]
    assert disabled_btn["actions"] == [] and "text" not in disabled_btn
    assert re.search(r"Switch @\d+ \[checked", yaml), yaml
    icon = [n for n in nodes if n.get("simpleName") == "IconButton"][0]
    assert f"IconButton @{icon['id']} [selected, click" in yaml
    submit_text, = [n for n in flutter_nodes if n.get("text") == "提交"]
    found = run.muse("find", "提交", "--exact", *run.target)
    match, = found["matches"]
    assert match["ref"] == f"@{submit_text['id']}"
    assert expand_node(run.muse, run.target, submit_text["id"], view) == submit_text

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.8)
    yaml_f, _, full_f = run.capture("focused")
    check_fields(yaml_f, full_f, "邮箱")

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.6)
    yaml_e, _, full_e = run.capture("explicit")
    check_fields(yaml_e, full_e, "姓名")
    print("form OK:", len(nodes), "nodes (unfocused -> 邮箱 -> 姓名)", flush=True)


def verify_capabilities(run):
    yaml, view, full = run.capture("capabilities")
    nodes = assert_ids_and_refs(full)
    by_class = lambda name: [n for n in nodes if n.get("simpleName") == name]
    for name in ("FilledButton", "CupertinoButton"):
        btn = by_class(name)[0]
        assert btn["actions"] == ["click"]
        assert f"{name} @{btn['id']} [click" in yaml
    custom, = [n for n in nodes if n.get("label") == "自绘"]
    assert custom["actions"] == ["click", "longClick"]
    assert f'@{custom["id"]} [label="自绘", click, longClick' in yaml
    for name in ("Switch", "CupertinoSwitch"):
        toggle = by_class(name)[0]
        assert toggle["state"].get("checked") is False
        assert toggle["actions"] == ["click"]
        assert f"@{toggle['id']} [unchecked, click" in yaml
    assert len([n for n in nodes if n["state"].get("checked") is False and "click" in n["actions"]]) == 4
    editor = by_class("CupertinoTextField")[0]
    assert "setText" in editor["actions"] and editor["state"].get("focused") is False
    checks = by_class("Checkbox")
    assert checks[0]["state"].get("checked") is False
    assert "checked" not in checks[1]["state"]
    assert checks[2]["state"].get("enabled") is False and checks[2]["state"].get("checked") is True
    assert checks[2]["actions"] == []
    assert re.search(r"50", by_class("Slider")[0].get("value", ""))
    merged = [n for n in by_class("MergeSemantics") if n["state"].get("checked") is True][0]
    assert merged["actions"] == ["click"]
    assert [a for n in walk([expand_node(run.muse, run.target, merged["id"], view)]) for a in n["actions"]] == ["click"]
    excluded = [n for n in by_class("ExcludeSemantics") if any(c.get("text") == "排除语义" for c in walk([n]))][0]
    assert [a for n in walk([excluded]) for a in n["actions"]] == []
    card, = [n for n in nodes if n.get("testId") == "card"]
    assert card["actions"] == ["click", "longClick"]
    assert [n["simpleName"] for n in walk([card]) if "click" in n["actions"]] == ["GestureDetector", "TextButton"]
    print("capabilities OK:", len(nodes), "nodes", flush=True)


def verify_axes(run):
    def check_axes(yaml, full):
        nodes = assert_ids_and_refs(full)
        for tid in ("horizontal", "vertical", "empty", "short"):
            host, = [n for n in nodes if n.get("testId") == tid]
            can_scroll = tid in ("horizontal", "vertical")
            assert host["state"].get("scrollable") is True, (tid, host)
            assert host["actions"] == (["scroll"] if can_scroll else []), (tid, host)
            line = next(l for l in yaml.splitlines() if f"@{host['id']} " in l)
            assert f'id="{tid}"' in line
            assert ("scroll" in line) is can_scroll
        assert len([n for n in nodes if "scroll" in n["actions"]]) == 2

    yaml, _, full = run.capture("axes")
    check_axes(yaml, full)
    assert "横 0" in yaml and "格 0" in yaml

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.5)
    yaml_end, _, full_end = run.capture("ends")
    check_axes(yaml_end, full_end)
    assert "横 7" in yaml_end and "格 17" in yaml_end
    print("axes OK: start and end scroll actions verified", flush=True)


def verify_touch(run):
    _, view, full = run.capture("touch")
    nodes = assert_ids_and_refs(full)
    for name, expect_blocked, expect_inferred in (
        ("AbsorbPointer", True, True),
        ("FilledButton", True, False),
        ("Listener", True, False),
        ("IgnorePointer", False, None),
    ):
        btn, = [
            n
            for n in nodes
            if n.get("simpleName") == "FilledButton" and any(c.get("text") == f"底层 {name}" for c in walk([n]))
        ]
        assert btn["actions"] == ["click"]
        vis = btn.get("visibility")
        if expect_blocked:
            assert vis and vis["kind"] == "blocked" and vis["byName"] == name and vis["inferred"] is expect_inferred, (
                name,
                vis,
            )
            blocker = expand_node(run.muse, run.target, vis["byId"], view)
            assert blocker["simpleName"] == name and blocker["visibility"]["kind"] == "hidden"
            assert blocker["actions"] == []
            if name == "FilledButton":
                assert blocker["state"]["enabled"] is False
        else:
            assert vis is None, (name, vis)

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.6)
    yaml_tapped, _, full_tapped = run.capture("tapped")
    assert_ids_and_refs(full_tapped)
    assert '"已触发 IgnorePointer"' in yaml_tapped, yaml_tapped
    print("touch OK: blockers verified + pointer dispatch only triggered IgnorePointer", flush=True)


def verify_list(run):
    yaml, _, full = run.capture("list")
    nodes = assert_ids_and_refs(full)
    list_node = [n for n in nodes if n.get("simpleName") == "ListView"][0]
    assert list_node["state"].get("scrollable") is True and list_node["actions"] == ["scroll"]
    assert f"ListView @{list_node['id']} [scroll" in yaml
    assert [n for n in nodes if n.get("text") == "Item 0"][0]["visibility"]["kind"] == "offscreen"
    assert not any(n.get("text") == "Item 499" for n in nodes)
    assert re.search(r"\+\d+ above", yaml) and re.search(r"\+\d+ below", yaml)
    print("list OK: cached offscreen rows vs unbuilt rows verified", flush=True)


def verify_stack(run):
    yaml, view, full = run.capture("stack")
    nodes = assert_ids_and_refs(full)
    blocker = [n for n in nodes if n.get("simpleName") == "FilledButton"][0]
    assert f"blocked by @{blocker['id']} (FilledButton)" in yaml
    assert re.search(r"\+\d+ hidden", yaml)
    assert "透明拦截" not in yaml
    assert expand_node(run.muse, run.target, blocker["id"], view)["visibility"]["kind"] == "hidden"
    print("stack OK: hidden transparent blocker resolved", flush=True)


def verify_modal_scene(scene, run):
    yaml, _, full = run.capture(scene)
    nodes = assert_ids_and_refs(full)
    by_id = {n["id"]: n for n in nodes}
    edits = [
        n
        for n in nodes
        if n.get("simpleName") == "ElevatedButton" and any(c.get("text", "").startswith("编辑 ") for c in walk([n]))
    ]
    assert len(edits) == 5, len(edits)
    blocked_edits = [n for n in edits if (n.get("visibility") or {}).get("kind") == "blocked"]
    if scene == "overlay":
        assert len(blocked_edits) > 0, edits
        assert "浮层操作" in yaml
    else:
        assert len(blocked_edits) == 5, edits
        barrier_ids = {n["id"] for n in nodes if n.get("simpleName") == "ModalBarrier"}
        if scene == "dialog":
            dialog_root, = [n for n in nodes if n.get("simpleName") == "AlertDialog"]
            dialog_ids = {n["id"] for n in walk([dialog_root])}
            for btn in edits:
                vis = btn["visibility"]
                assert vis["byId"] in dialog_ids or vis["byId"] in barrier_ids, by_id[vis["byId"]]
            fab, = [n for n in nodes if n.get("simpleName") == "FloatingActionButton"]
            assert fab["visibility"]["kind"] == "blocked" and fab["visibility"]["byId"] in barrier_ids
            save_btn, = [
                n
                for n in nodes
                if n.get("simpleName") == "FilledButton" and any(c.get("text") == "保存" for c in walk([n]))
            ]
            assert "visibility" not in save_btn and "click" in save_btn["actions"]
            assert "保存修改？" in yaml
        else:
            assert any(btn["visibility"]["byId"] in barrier_ids for btn in blocked_edits)
            apply_btn, = [
                n
                for n in nodes
                if n.get("simpleName") == "FilledButton" and any(c.get("text") == "应用筛选" for c in walk([n]))
            ]
            assert "visibility" not in apply_btn and "click" in apply_btn["actions"]
            assert "应用筛选" in yaml
    print(f"{scene} OK: {len(blocked_edits)}/5 blocked edits verified", flush=True)


def verify_hybrid(run):
    yaml, _, full = run.capture("hybrid")
    nodes = assert_ids_and_refs(full)
    assert "iOS / Native host" in yaml
    banner, = [n for n in nodes if n.get("testId") == "native-host-banner"]
    assert banner["origin"] == "uikit" and banner["text"] == "iOS / Native host"
    pv_host, = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") == 0]
    assert pv_host["origin"] == "flutter" and "clipRect" not in pv_host["ext"]
    native_label, = [n for n in walk([pv_host]) if n["origin"] == "uikit" and n.get("text") == "iOS UILabel #0"]
    assert native_label["bounds"]["width"] > 0 and native_label["bounds"]["height"] > 0
    assert native_label["bounds"]["y"] > banner["bounds"]["y"]
    print("hybrid OK: native banner + UiKitView embedded UILabel", native_label["bounds"], flush=True)


def verify_native_clip(run):
    yaml, view, full = run.capture("native-clip")
    nodes = assert_ids_and_refs(full)
    pvs = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") is not None]
    assert len(pvs) == 3, len(pvs)
    labels = {n["text"]: n for n in nodes if n["origin"] == "uikit" and " · " in (n.get("text") or "")}
    assert set(labels.keys()) == {
        "第一组 · 上",
        "第一组 · 下",
        "第二组 · 上",
        "第二组 · 下",
        "第三组 · 上",
        "第三组 · 下",
    }, sorted(labels.keys())
    for key in ("第一组 · 上", "第一组 · 下", "第二组 · 上"):
        assert "visibility" not in labels[key]
        assert key in yaml
    for key in ("第二组 · 下", "第三组 · 上", "第三组 · 下"):
        vis = labels[key].get("visibility") or {}
        assert vis.get("kind") == "offscreen" and vis.get("direction") == "below", (key, vis)
        assert key not in yaml
    third_mount, = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") == 2]
    third_stack, = [n for n in walk([third_mount]) if n["origin"] == "uikit" and n["simpleName"] == "UIStackView"]
    assert third_stack["bounds"]["width"] > 0 and third_stack["bounds"]["height"] > 0 and third_stack["bounds"]["y"] > 0
    assert (third_stack.get("visibility") or {}).get("kind") == "offscreen"
    clipped = labels["第二组 · 下"]
    assert expand_node(run.muse, run.target, clipped["id"], view)["text"] == "第二组 · 下"
    found = run.muse("find", "第二组 · 下", *run.target)
    assert found["matches"][0]["ref"] == f"@{clipped['id']}"
    print("native-clip OK: visible, partial, and detached offscreen UiKitViews verified", flush=True)


def verify_native_overlay(run):
    _, _, full = run.capture("native-overlay")
    nodes = assert_ids_and_refs(full)
    shield, = [n for n in nodes if n.get("testId") == "native-shield"]
    submit_btn, = [
        n
        for n in nodes
        if n.get("simpleName") == "FilledButton" and any(c.get("text") == "提交" for c in walk([n]))
    ]
    vis = submit_btn.get("visibility") or {}
    assert vis.get("kind") == "blocked" and vis.get("byId") == shield["id"], (submit_btn, shield["id"])
    occ = (submit_btn.get("ext") or {}).get("occlusion") or {}
    assert occ.get("coverage") == "full" and any(b["byId"] == shield["id"] for b in occ.get("blockers", [])), occ
    print("native-overlay OK: UIKit shield blocks Flutter button via windowHitTest", flush=True)


def verify_dual_and_restart(run):
    yaml_dual, view_dual, full_dual = run.capture("dual", mounts=2)
    nodes = assert_ids_and_refs(full_dual)
    labels = sorted(
        n["text"] for n in nodes if n["origin"] == "uikit" and (n.get("text") or "").startswith("iOS UILabel #0")
    )
    assert labels == ["iOS UILabel #0 dual-A", "iOS UILabel #0 dual-B"], labels
    if run.recorder is not None:
        rebuild_entry = {
            "yaml": yaml_dual,
            "full": full_dual,
            "png": run.recorder["dual"]["png"],
        }
        if "measurements" in run.recorder["dual"]:
            rebuild_entry["measurements"] = run.recorder["dual"]["measurements"]
        run.recorder["rebuild"] = rebuild_entry

    os.kill(run.pid, signal.SIGUSR1)
    pending_error = None
    deadline = time.monotonic() + 25.0
    while True:
        proc = run.muse.raw("tree", "--format", "yaml", *run.target)
        if proc.returncode != 0:
            body = json.loads(proc.stdout)
            err = body.get("error", {})
            assert err.get("code") == "NOT_FOUND" and "Flutter snapshot channel not ready" in err.get("message", ""), (
                body
            )
            pending_error = err
            if time.monotonic() >= deadline:
                raise AssertionError("Timed out waiting for dual-C recovery")
            time.sleep(0.5)
            continue
        view = parse_snapshot(proc.stdout)
        recovered = json.loads(Path(view["snapshotPath"]).read_text())
        rec_nodes = assert_ids_and_refs(recovered)
        rec_labels = sorted(
            n["text"]
            for n in rec_nodes
            if n["origin"] == "uikit" and (n.get("text") or "").startswith("iOS UILabel #0")
        )
        if rec_labels == ["iOS UILabel #0 dual-A", "iOS UILabel #0 dual-C"]:
            assert view["snapshotId"] != view_dual["snapshotId"]
            run.record("rebuilt", proc.stdout, recovered, pending_error)
            break
        if time.monotonic() >= deadline:
            raise AssertionError(("dual-C never appeared", rec_labels))
        time.sleep(0.5)
    assert pending_error is not None, "Expected NOT_FOUND while dual-C delays Binding init by 11s"
    print("dual + delayed restart OK: dual-A/dual-B -> NOT_FOUND -> dual-A/dual-C", flush=True)


def verify_transition(run):
    _, view, full = run.capture("transition")
    nodes = assert_ids_and_refs(full)
    old_btn, = [n for n in nodes if n.get("text") == "旧页面"]

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.7)
    assert expand_node(run.muse, run.target, old_btn["id"], view)["text"] == "旧页面"

    yaml_nav, _, full_nav = run.capture("navigated")
    assert_ids_and_refs(full_nav)
    assert "新页面" in yaml_nav
    assert json.loads(Path(view["snapshotPath"]).read_text()) == full
    stale = run.muse("tree", f"@{old_btn['id']}", *run.target, exit_code=3)
    assert stale["code"] == "STALE_REF", stale
    print("transition OK: old snapshot readable before refresh, STALE_REF after refresh", flush=True)


def verify_timeout(budget, run):
    key = f"timeout-{budget}"
    _, _, full = run.capture(key)
    nodes = assert_ids_and_refs(full)
    pause, = [n for n in nodes if n.get("text") == "暂停"]

    os.kill(run.pid, signal.SIGUSR1)
    time.sleep(0.15)
    failed_proc = run.muse.raw("tree", *run.target, "--timeout", budget, "--format", "json")
    assert failed_proc.returncode != 0, failed_proc.stdout
    failed_body = json.loads(failed_proc.stdout)
    assert failed_body["error"]["code"] == "TIMEOUT", failed_body

    stale_now = run.muse("tree", f"@{pause['id']}", *run.target, exit_code=3)
    assert stale_now["code"] == "STALE_REF", stale_now

    time.sleep(3.2)
    stale_after = run.muse("tree", f"@{pause['id']}", *run.target, exit_code=3)
    assert stale_after["code"] == "STALE_REF", stale_after

    _, view_rec, full_rec = run.capture(f"recovered-{budget}", failed_body["error"])
    assert_ids_and_refs(full_rec)
    found = run.muse("find", "暂停", *run.target)
    assert found["snapshotId"] == view_rec["snapshotId"] and len(found["matches"]) == 1
    print(f"timeout-{budget} OK: TIMEOUT -> STALE_REF -> recovered", flush=True)


def verify_flutter_rpc(device, pid):
    listeners = output("lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN", "-Fn")
    ports = [int(line.split(":")[1]) for line in listeners.splitlines() if line.startswith("n127.0.0.1:")]
    port, = [port for port in ports if 27100 <= port <= 27119]
    with socket.create_connection(("127.0.0.1", port), timeout=10) as client, client.makefile("rb") as replies:
        def read():
            size = int.from_bytes(replies.read(4), "big")
            return json.loads(replies.read(size))

        def send(**message):
            data = json.dumps(message).encode()
            client.sendall(len(data).to_bytes(4, "big") + data)

        hello = read()["params"]
        assert hello["device"]["simulatorUdid"] == device and hello["app"]["pid"] == pid
        send(method="session.welcome", params=dict(protocol=hello["protocol"], daemonVersion="1", sessionId="flutter"))
        for include_hidden in (True, False):
            send(method="ui.getTree", id=str(include_hidden), params={"includeHidden": include_hidden})
            result = read()["result"]
            nodes = assert_ids_and_refs({"tree": result["roots"], "pages": result["pages"]})
            flutter = [n for n in nodes if n["origin"] == "flutter"]
            assert sum(n["simpleName"] == "Builder" for n in flutter) >= 300
            button, = [n for n in flutter if n["simpleName"] == "ElevatedButton"
                       and any(child.get("text") == "底层按钮" for child in walk([n]))]
            visibility = button.get("visibility", {})
            if include_hidden:
                blocker, = [n for n in flutter if n["simpleName"] == "FilledButton"
                            and any(child.get("text") == "透明拦截" for child in walk([n]))]
                assert blocker["visibility"]["kind"] == "hidden"
                assert visibility["kind"] == "blocked" and visibility["byId"] == blocker["id"], visibility
            else:
                assert visibility.get("kind") != "blocked", visibility
            assert any(n.get("text") == "透明拦截" for n in flutter) == include_hidden
            assert any(n.get("visibility", {}).get("kind") == "hidden" for n in flutter) == include_hidden
    print("Platform view lookup, deep tree and includeHidden OK", flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    report_path = os.environ.get("MUSE_FLUTTER_IOS_REPORT")
    recorder = {} if report_path else None
    ensure_built()
    output("xcrun", "simctl", "install", device, str(APP))

    with muse_cli_with_env() as muse:
        current, = [d for d in muse("devices")["devices"] if d["id"] == device]
        environment = {
            "device": current,
            "xcode": output("xcodebuild", "-version").splitlines()[0],
            "minOS": "15.0",
            "system": output("sw_vers", "-productVersion"),
            "pm": PM,
        }

        if PM == "cocoapods":
            environment["linkage"] = LINKAGE

        scenes = (
            ("groups", verify_groups),
            ("form", verify_form),
            ("capabilities", verify_capabilities),
            ("axes", verify_axes),
            ("touch", verify_touch),
            ("list", verify_list),
            ("stack", verify_stack),
            ("dialog", partial(verify_modal_scene, "dialog")),
            ("sheet", partial(verify_modal_scene, "sheet")),
            ("overlay", partial(verify_modal_scene, "overlay")),
            ("hybrid", verify_hybrid),
            ("native-clip", verify_native_clip),
            ("native-overlay", verify_native_overlay),
            ("dual", verify_dual_and_restart),
            ("transition", verify_transition),
            ("timeout", partial(verify_timeout, "2s")),
            ("timeout", partial(verify_timeout, "700ms")),
        )
        for scene, check in scenes:
            with running_scene(device, scene) as pid, locked_scene(muse, device, pid, recorder) as run:
                check(run)
            wait_app(muse, device, BUNDLE, None)

    with running_scene(device, "regression") as pid:
        with muse_cli_with_env() as muse, locked_scene(muse, device, pid, None) as run:
            run.capture(None)
        verify_flutter_rpc(device, pid)

    if report_path:
        out = Path(report_path)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(
            json.dumps(
                {
                    "device": current["model"],
                    "os": f"iOS {current['osVersion']}",
                    "osVersion": current["osVersion"],
                    "environment": environment,
                    "samples": recorder,
                },
                ensure_ascii=False,
            )
        )
        print(f"Wrote raw report to {out}", flush=True)

    print(f"All 18 iOS Flutter E2E scenes passed on {device} (iOS {current['osVersion']})", flush=True)


if __name__ == "__main__":
    main()
