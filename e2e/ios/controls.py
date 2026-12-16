import json
import os
from pathlib import Path

from session import muse_cli, parse_snapshot, running_app, wait_app, walk


def verify(muse, target):
    yaml = muse("tree", "--format", "yaml", *target)
    view = parse_snapshot(yaml)
    path = Path(view["snapshotPath"])
    full = json.loads(path.read_text())
    assert "HiddenPhrase" not in path.read_text() + yaml
    assert full["snapshotId"] == view["snapshotId"]
    nodes = list(walk(full["tree"]))
    all_items = nodes + list(walk(full["pages"]))
    assert len({item["id"] for item in all_items}) == len(all_items)

    def node(name):
        item, = [n for n in nodes if n.get("testId") == name]
        return item

    def check(name, actions, **states):
        item = node(name)
        assert item["actions"] == actions, item
        assert all(item["state"].get(key) is value for key, value in states.items()), item
        if name in ("passive", "wrapper"):
            return
        row, = [line for line in yaml.splitlines() if f" @{item['id']} [" in line]
        flags = row.split("[", 1)[1].split("]", 1)[0].split(", ")
        for action in ("click", "longClick", "doubleClick", "swipe", "drag", "pinch", "rotate", "setText", "scroll"):
            assert (action in flags) == (action in actions), row
        for state, flag, value in (("enabled", "disabled", False), ("checked", "unchecked", False),
                                   ("checked", "checked", True), ("focused", "focused", True),
                                   ("selected", "selected", True)):
            assert (flag in flags) == (item["state"].get(state) is value), row

    def search(names, *args):
        result = muse("find", *args, *target)
        assert result["snapshotId"] == view["snapshotId"] and result["snapshotPath"] == str(path)
        assert [m["ref"] for m in result["matches"]] == [f"@{node(name)['id']}" for name in names], result

    title = node("title")
    assert [title[k] for k in ("text", "label", "hint", "value")] == [
        "Invoices", "Invoice history", "Recent activity", "Two items"
    ]
    assert title["state"] == {"enabled": True}
    assert node("save")["text"] == "Save" and "label" not in node("save")
    search(["save"], "Save", "--exact")
    search(["title"], "Invoice history", "--exact", "--id", "title")
    search(["title"], "Two items", "--exact")
    check("save", [])
    check("off", [], enabled=False, checked=False)
    check("on", [], enabled=True, checked=True)
    for name in ("off", "on"):
        assert node(name)["value"] == name
        assert not any(n["actions"] for n in walk([node(name)])), node(name)
    check("product", ["click"], selected=True)
    check("favorite", ["click"], selected=False)
    check("wrapper", [])
    check("gesture", ["click", "longClick", "doubleClick", "swipe", "drag", "pinch", "rotate"])
    assert node("gesture")["ext"]["actionParams"] == {
        "longClick": {"minimumDurationMs": 500}, "swipe": {"direction": "left"}
    }
    check("passive", [])
    assert [n["testId"] for n in walk([node("product")]) if "click" in n["actions"]] == ["product", "favorite"]
    assert node("field")["hint"] == "Reference" and node("field")["text"] == "Draft"
    for name in ("field", "editor", "secure"):
        check(name, ["setText"], enabled=True, focused=False)
    check("read-only", [], enabled=True, focused=False)
    check("disabled", [], enabled=False, focused=False)
    check("short", [], scrollable=True)
    check("scroll", ["scroll"], scrollable=True)
    check("rows", ["scroll"], scrollable=True)
    assert node("mounted")["origin"] == "uikit"
    assert node("painted")["origin"] == "a11y" and node("painted")["source"] == "accessibilityElements"
    assert node("group")["source"] == node("peer")["source"] == "accessibilityElementAtIndex"
    assert node("group")["children"] == [node("nested")]
    assert [n["testId"] for n in node("canvas")["children"]] == ["mounted", "painted"]
    scale = full["screen"]["scale"]

    def bounds(x, y, width, height):
        return dict(x=x * scale, y=y * scale, width=width * scale, height=height * scale)

    assert node("painted")["bounds"] == bounds(33, 342, 72, 20), node("painted")
    assert node("nested")["bounds"] == node("peer")["bounds"] == bounds(25, 496, 90, 24)
    check("unplaced", ["click"])
    unplaced = node("unplaced")
    assert unplaced["bounds"] == bounds(0, 0, 0, 0) and unplaced["ext"] == {"geometry": "unavailable"}, unplaced
    assert unplaced["children"] == [node("positioned")]
    assert node("positioned")["bounds"] == bounds(40, 540, 60, 15)
    search(["unplaced"], "Unplaced action", "--exact")
    check("painted", ["click"], selected=True)
    check("nested", ["click"], enabled=False)
    check("peer", [])
    search(["painted"], "Painted action", "--exact")
    search(["painted"], "Open chart", "--exact", "--id", "painted")
    search(["nested", "peer"], "Same label", "--exact")
    expanded = muse("tree", f"@{node('group')['id']}", "--full", "--format", "json", *target)
    assert expanded["tree"] == [node("group")] and expanded["snapshotId"] == view["snapshotId"], expanded

    created = int(node("rows")["value"])
    assert 0 < created < 500 and not any(n.get("testId") == "row-499" for n in nodes)
    refreshed = muse("tree", "--full", "--format", "json", *target)
    rows, = [n for n in walk(refreshed["tree"]) if n.get("testId") == "rows"]
    assert int(rows["value"]) == created, rows
    print(yaml, "rows created", created, "of 500", flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse, running_app(device, "Controls") as (bundle, pid):
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            verify(muse, ("--app", bundle, "--lock", lock))
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
