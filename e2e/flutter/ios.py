import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "ios"))

from session import CLI, output, parse_snapshot, wait_app, walk  # noqa: E402

PM = os.environ.get("MUSE_IOS_FLUTTER_PM", "spm")
if PM == "cocoapods":
    BUNDLE = "dev.mobileuse.iosSnapshotDemoCocoapods"
    APP = HERE / "build/ios_snapshot_demo_cocoapods/build/ios/iphonesimulator/Runner.app"
else:
    BUNDLE = "dev.mobileuse.iosSnapshotDemo"
    APP = HERE / "build/ios_snapshot_demo/build/ios/iphonesimulator/Runner.app"


def ensure_built():
    if os.environ.get("MUSE_SKIP_FLUTTER_IOS_BUILD") == "1" and APP.exists():
        return
    subprocess.check_call(["bash", str(HERE / "build-ios.sh")])
    assert APP.exists(), APP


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
        subprocess.run(["xcrun", "simctl", "terminate", device, BUNDLE], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def capture_when_ready(muse, target, *, timeout=25.0):
    deadline = time.monotonic() + timeout
    while True:
        result = muse.raw("tree", *target)
        if result.returncode == 0:
            view = parse_snapshot(result.stdout)
            full = json.loads(Path(view["snapshotPath"]).read_text())
            return result.stdout, view, full
        body = json.loads(result.stdout)
        err = body.get("error", {})
        if err.get("code") == "NOT_FOUND" and "Flutter snapshot channel not ready" in err.get("message", ""):
            if time.monotonic() >= deadline:
                raise AssertionError(("Flutter channel never became ready", body))
            time.sleep(0.3)
            continue
        raise AssertionError(("Unexpected tree error", result.returncode, body))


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
            if exit_code == 0 and args[0] == "tree" and "--format" not in args:
                return result.stdout
            body = json.loads(result.stdout)
            assert body["ok"] == (exit_code == 0), body
            return body["data"] if body["ok"] else body["error"]

        muse.raw = raw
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


def verify_form(muse, target):
    yaml, view, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    assert full["screen"]["unit"] == "px" and "truncated" not in full
    flutter_nodes = [n for n in nodes if n["origin"] == "flutter"]
    assert len(flutter_nodes) > 30, len(flutter_nodes)

    hints = {n.get("hint"): n for n in flutter_nodes if n.get("hint")}
    assert "setText" in hints["邮箱"]["actions"]
    assert "setText" in hints["姓名"]["actions"]
    assert "setText" not in hints["只读"]["actions"]
    assert not hints["停用"]["state"]["enabled"] and hints["停用"]["actions"] == []

    submit_text, = [n for n in flutter_nodes if n.get("text") == "提交"]
    found = muse("find", "提交", "--exact", *target)
    match, = found["matches"]
    assert match["ref"] == f"@{submit_text['id']}"
    expanded = muse("tree", match["ref"], "--full", "--format", "json", *target)
    assert expanded["tree"] == [submit_text]
    assert expanded["snapshotId"] == found["snapshotId"] == view["snapshotId"]
    print("form OK:", len(nodes), "nodes", flush=True)


def verify_dialog(muse, target):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    by_id = {n["id"]: n for n in nodes}
    edits = [n for n in nodes if n.get("simpleName") == "ElevatedButton" and any(c.get("text", "").startswith("编辑 ") for c in walk([n]))]
    assert len(edits) == 5, len(edits)
    dialog_root, = [n for n in nodes if n.get("simpleName") == "AlertDialog"]
    dialog_ids = {n["id"] for n in walk([dialog_root])}
    barrier_ids = {n["id"] for n in nodes if n.get("simpleName") == "ModalBarrier"}
    for btn in edits:
        vis = btn.get("visibility") or {}
        assert vis.get("kind") == "blocked", btn
        assert vis["byId"] in dialog_ids or vis["byId"] in barrier_ids, by_id[vis["byId"]]
    fab, = [n for n in nodes if n.get("simpleName") == "FloatingActionButton"]
    fab_vis = fab.get("visibility") or {}
    assert fab_vis.get("kind") == "blocked" and fab_vis["byId"] in barrier_ids, fab_vis
    save_btn, = [n for n in nodes if n.get("simpleName") == "FilledButton" and any(c.get("text") == "保存" for c in walk([n]))]
    assert "visibility" not in save_btn and "click" in save_btn["actions"], save_btn
    print("dialog OK: 5 blocked edits, unblocked save button", flush=True)


def verify_touch(muse, target):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    for label, expect_blocked, expect_inferred in (
        ("底层 AbsorbPointer", True, True),
        ("底层 FilledButton", True, False),
        ("底层 Listener", True, False),
        ("底层 IgnorePointer", False, None),
    ):
        btn, = [n for n in nodes if n.get("simpleName") == "FilledButton" and any(c.get("text") == label for c in walk([n]))]
        vis = btn.get("visibility")
        if expect_blocked:
            assert vis and vis["kind"] == "blocked" and vis["inferred"] is expect_inferred, (label, vis)
        else:
            assert vis is None, (label, vis)
    print("touch OK: AbsorbPointer/FilledButton/Listener blocked, IgnorePointer clear", flush=True)


def verify_hybrid(muse, target):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    banner, = [n for n in nodes if n.get("testId") == "native-host-banner"]
    assert banner["origin"] == "uikit" and banner["text"] == "iOS / Native host"
    pv_host, = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") == 0]
    assert pv_host["origin"] == "flutter" and "clipRect" not in pv_host["ext"]
    native_label, = [n for n in walk([pv_host]) if n["origin"] == "uikit" and n.get("text") == "iOS UILabel #0"]
    assert native_label["bounds"]["width"] > 0 and native_label["bounds"]["height"] > 0
    assert native_label["bounds"]["y"] > banner["bounds"]["y"]
    print("hybrid OK: native banner + UiKitView embedded UILabel", native_label["bounds"], flush=True)


def verify_native_clip(muse, target):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    pvs = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") is not None]
    assert len(pvs) == 3, len(pvs)
    labels = {n["text"]: n for n in nodes if n["origin"] == "uikit" and " · " in (n.get("text") or "")}
    assert set(labels.keys()) == {
        "第一组 · 上", "第一组 · 下",
        "第二组 · 上", "第二组 · 下",
        "第三组 · 上", "第三组 · 下",
    }, sorted(labels.keys())
    assert "visibility" not in labels["第一组 · 上"]
    assert "visibility" not in labels["第一组 · 下"]
    assert "visibility" not in labels["第二组 · 上"]
    assert (labels["第二组 · 下"].get("visibility") or {}).get("kind") == "offscreen"
    third_mount, = [n for n in nodes if (n.get("ext") or {}).get("platformViewId") == 2]
    third_stack, = [n for n in walk([third_mount]) if n["origin"] == "uikit" and n["simpleName"] == "UIStackView"]
    assert third_stack["bounds"]["width"] > 0 and third_stack["bounds"]["height"] > 0 and third_stack["bounds"]["y"] > 0, third_stack["bounds"]
    assert (third_stack.get("visibility") or {}).get("kind") == "offscreen"
    assert (third_stack.get("visibility") or {}).get("direction") == "below"
    for key in ("第三组 · 上", "第三组 · 下"):
        node = labels[key]
        vis = node.get("visibility") or {}
        assert vis.get("kind") == "offscreen" and vis.get("direction") == "below", (key, vis)
    print("native-clip OK: visible, partial, and detached offscreen UiKitViews verified", flush=True)


def verify_native_overlay(muse, target):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    shield, = [n for n in nodes if n.get("testId") == "native-shield"]
    submit_btn, = [n for n in nodes if n.get("simpleName") == "FilledButton" and any(c.get("text") == "提交" for c in walk([n]))]
    vis = submit_btn.get("visibility") or {}
    assert vis.get("kind") == "blocked" and vis.get("byId") == shield["id"], (submit_btn, shield["id"])
    occ = (submit_btn.get("ext") or {}).get("occlusion") or {}
    assert occ.get("coverage") == "full" and any(b["byId"] == shield["id"] for b in occ.get("blockers", [])), occ
    print("native-overlay OK: UIKit shield blocks Flutter button via windowHitTest", flush=True)


def verify_dual_and_restart(muse, target, pid):
    _, _, full = capture_when_ready(muse, target)
    nodes = assert_ids_and_refs(full)
    labels = sorted(n["text"] for n in nodes if n["origin"] == "uikit" and (n.get("text") or "").startswith("iOS UILabel #0"))
    assert labels == ["iOS UILabel #0 dual-A", "iOS UILabel #0 dual-B"], labels

    os.kill(pid, signal.SIGUSR1)
    saw_not_ready = False
    deadline = time.monotonic() + 25.0
    while True:
        proc = muse.raw("tree", *target)
        if proc.returncode != 0:
            body = json.loads(proc.stdout)
            err = body.get("error", {})
            assert err.get("code") == "NOT_FOUND" and "Flutter snapshot channel not ready" in err.get("message", ""), body
            saw_not_ready = True
            if time.monotonic() >= deadline:
                raise AssertionError("Timed out waiting for dual-C recovery")
            time.sleep(0.5)
            continue
        view = parse_snapshot(proc.stdout)
        recovered = json.loads(Path(view["snapshotPath"]).read_text())
        rec_nodes = assert_ids_and_refs(recovered)
        rec_labels = sorted(n["text"] for n in rec_nodes if n["origin"] == "uikit" and (n.get("text") or "").startswith("iOS UILabel #0"))
        if rec_labels == ["iOS UILabel #0 dual-A", "iOS UILabel #0 dual-C"]:
            break
        if time.monotonic() >= deadline:
            raise AssertionError(("dual-C never appeared", rec_labels))
        time.sleep(0.5)
    assert saw_not_ready, "Expected NOT_FOUND while dual-C delays Binding init by 11s"
    print("dual + delayed restart OK: dual-A/dual-B -> NOT_FOUND -> dual-A/dual-C", flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    ensure_built()
    output("xcrun", "simctl", "install", device, str(APP))

    with muse_cli_with_env() as muse:
        for scene, check in (
            ("form", verify_form),
            ("dialog", verify_dialog),
            ("touch", verify_touch),
            ("hybrid", verify_hybrid),
            ("native-clip", verify_native_clip),
            ("native-overlay", verify_native_overlay),
        ):
            with running_scene(device, scene) as pid:
                wait_app(muse, device, BUNDLE, pid)
                lock = muse("lock", "-d", device)["lockId"]
                try:
                    check(muse, ("--app", BUNDLE, "--lock", lock))
                finally:
                    muse("unlock", "--lock", lock)
            wait_app(muse, device, BUNDLE, None)

        with running_scene(device, "dual") as pid:
            wait_app(muse, device, BUNDLE, pid)
            lock = muse("lock", "-d", device)["lockId"]
            try:
                verify_dual_and_restart(muse, ("--app", BUNDLE, "--lock", lock), pid)
            finally:
                muse("unlock", "--lock", lock)
        wait_app(muse, device, BUNDLE, None)
    print(f"All iOS Flutter E2E scenes passed on {device}", flush=True)


if __name__ == "__main__":
    main()
