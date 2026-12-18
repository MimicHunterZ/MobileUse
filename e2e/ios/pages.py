import json
import os
import signal
import time
from pathlib import Path

from session import muse_cli, running_app, wait_app, walk


def snapshot(muse, target):
    result = muse("tree", "--full", "--format", "json", *target)
    saved = json.loads(Path(result["snapshotPath"]).read_text())
    assert result["snapshotId"] == saved["snapshotId"] and result["tree"] == saved["tree"]
    nodes = list(walk(saved["tree"]))
    pages = list(walk(saved["pages"]))
    by_id = {node["id"]: node for node in nodes}
    assert len({item["id"] for item in nodes + pages}) == len(nodes) + len(pages)
    assert all(page["rootId"] in by_id for page in pages if "rootId" in page), pages
    assert not any(p["simpleName"] in ("DetachedPage", "UnloadedPage") for p in pages), pages
    assert "hasWindowFocus" not in saved["screen"]
    print(saved["screen"], [w.get("testId") for w in saved["tree"]], [p["simpleName"] for p in pages], flush=True)
    return saved, by_id


def expand(muse, target, saved, nodes, name):
    page, = [p for p in walk(saved["pages"]) if p["simpleName"] == name]
    root = nodes[page["rootId"]]
    ref = f"@{page['id']}"
    result = muse("tree", ref, "--full", "--format", "json", *target)
    assert result["snapshotId"] == saved["snapshotId"] and result["tree"] == [root], result
    assert json.loads(Path(result["snapshotPath"]).read_text()) == saved
    print(name, ref, "root", root["id"], flush=True)
    return root


def verify(muse, target, pid, multiple):
    def advance():
        os.kill(pid, signal.SIGUSR1)
        time.sleep(0.5)

    for index in range(2):
        if index:
            advance()
        saved, nodes = snapshot(muse, target)
        windows = [w for w in saved["tree"] if w.get("testId") in ("low", "main", "peer", "high")]
        assert [w["testId"] for w in windows] == ["low", "main", "peer", "high"], windows
        frame = windows[0]["bounds"]
        origin = saved["screen"]["windowOrigin"]
        assert origin == {"x": frame["x"], "y": frame["y"]} and origin["x"] and origin["y"], origin
        assert expand(muse, target, saved, nodes, "DetailPage")["testId"] == "detail"

    advance()
    saved, nodes = snapshot(muse, target)
    tabs, = [p for p in saved["pages"] if p["simpleName"] == "UITabBarController"]
    children = {p["simpleName"]: p for p in tabs["children"]}
    assert tabs["isContainer"] and children["UINavigationController"]["isContainer"], tabs
    assert children["UIAlertController"]["isPresented"], tabs
    assert not any("drag" in n["actions"] for n in nodes.values())
    assert any(p["simpleName"] == "DetailPage" for p in children["UINavigationController"]["children"])
    alert = expand(muse, target, saved, nodes, "UIAlertController")
    assert any(n.get("text") == "Review changes" for n in walk([alert]))

    advance()
    saved, nodes = snapshot(muse, target)
    assert expand(muse, target, saved, nodes, "OtherPage")["testId"] == "other"
    assert all(p["simpleName"] not in ("DetailPage", "UIAlertController") for p in walk(saved["pages"]))

    advance()
    # The app remains active, so the SDK discovers the hidden windows after dispatch.
    old = expand(muse, target, saved, nodes, "OtherPage")
    error = muse("tree", "--format", "json", *target, exit_code=8)
    assert error["code"] == "APP_NOT_FOREGROUND", error
    stale = muse("tree", f"@{old['id']}", "--format", "json", *target, exit_code=3)
    assert stale["code"] == "STALE_REF", stale
    print(error, stale, flush=True)
    advance()
    saved, nodes = snapshot(muse, target)
    assert expand(muse, target, saved, nodes, "OtherPage")["testId"] == "other"

    if multiple:
        advance()
        time.sleep(2)
        error = muse("tree", "--format", "json", *target, exit_code=2)
        assert error["code"] == "AMBIGUOUS", error
        print(error, flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse, running_app(device, "Pages") as (bundle, pid):
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            target = ("--app", bundle, "--lock", lock)
            verify(muse, target, pid, os.environ.get("MUSE_IOS_MULTISCENE") == "1")
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
