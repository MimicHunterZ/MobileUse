import json
import os
import signal
import socket
import subprocess
from pathlib import Path

from session import YAML, muse_cli, output, running_app, wait_app, walk


def verify_ids(nodes, pages):
    views = {node["id"] for node in nodes}
    ids = sorted(node["id"] for node in nodes + pages)
    assert ids == list(range(ids[0], ids[0] + len(ids)))
    assert all(page.get("rootId") in views for page in pages)
    return ids


def verify_rpc(device, bundle, pid):
    listeners = output("lsof", "-nP", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN", "-Fn")
    port, = [int(line.split(":")[1]) for line in listeners.splitlines() if line.startswith("n127.0.0.1:")]
    with socket.create_connection(("127.0.0.1", port), timeout=10) as client, client.makefile("rb") as replies:
        def read():
            size = int.from_bytes(replies.read(4), "big")
            return json.loads(replies.read(size))

        def send(**message):
            data = json.dumps(message).encode()
            client.sendall(len(data).to_bytes(4, "big") + data)

        hello = read()["params"]
        assert hello["device"]["simulatorUdid"] == device
        assert hello["app"]["id"] == bundle and hello["app"]["pid"] == pid
        send(method="session.welcome", params=dict(protocol=hello["protocol"], daemonVersion="1", sessionId="mixed"))
        send(method="ui.getTree", id="mixed", params={"includeHidden": True})
        result = read()["result"]
        ids = verify_ids(list(walk(result["roots"])), list(walk(result["pages"])))
        assert ids[0] == 1 and ids[-1] == result["maxLocalId"]
        print("RPC maxLocalId", ids[-1], flush=True)


def verify(muse, target, pid):
    def read():
        yaml = muse("tree", *target)
        view = json.loads(subprocess.check_output([YAML, "--single", "--strict", "--json"], input=yaml, text=True))
        snapshot = json.loads(Path(view["snapshotPath"]).read_text())
        assert view["snapshotId"] == snapshot["snapshotId"] and "truncated" not in snapshot
        nodes = list(walk(snapshot["tree"]))
        pages = list(walk(snapshot["pages"]))
        ids = verify_ids(nodes, pages)
        by_id = {node["id"]: node for node in nodes}

        def tagged(key):
            node, = [n for n in nodes if n.get("testId") == key]
            return node

        def expand(ref, node):
            full = muse("tree", ref, "--full", "--format", "json", *target)
            assert full["snapshotId"] == view["snapshotId"] and full["snapshotPath"] == view["snapshotPath"]
            assert full["tree"] == [node]

        field = tagged("name")
        toggle = tagged("enabled")
        scroll = tagged("list")
        assert field["origin"] == toggle["origin"] == scroll["origin"] == "uikit"
        assert field["actions"] == ["setText"] and field["hint"] == "Name" and not field["state"]["focused"]
        assert toggle["role"] == "switch" and "Available" in yaml
        assert scroll["actions"] == ["scroll"] and scroll["state"]["scrollable"]
        for key in ("name", "enabled", "list", "inner", "outer", "star"):
            node = tagged(key)
            assert f" @{node['id']} [" in yaml and f'id="{key}"' in yaml, key
        assert [n for n in nodes if "setText" in n["actions"]] == [field]
        assert [n for n in nodes if "scroll" in n["actions"]] == [scroll]

        outer = tagged("outer")
        nested = list(walk([outer]))
        assert tagged("panel") in nested and tagged("inner") in nested
        assert sorted(n.get("testId", "") for n in nested if "click" in n["actions"]) == ["inner", "outer", "star"]
        assert any(n.get("text") == "Inner title" for n in walk([tagged("inner")]))
        assert tagged("star")["origin"] == "uikit" and tagged("inner")["origin"] == "swiftui"
        for key, title in (("raised", "Raised"), ("lower", "Lower")):
            branch = list(walk([tagged(key)]))
            assert [n["text"] for n in branch if n.get("text")] == [title]
            mount, = [n["ext"] for n in branch if n.get("ext", {}).get("mountSource")]
            assert mount["mountSource"] == "stackOrder" and mount["mountCandidates"] == 2
        for key, count in (("ambiguous", 2), ("back", 3), ("front", 3), ("extra", 3)):
            branch = list(walk([tagged(key)]))
            assert all(n["origin"] == "swiftui" for n in branch)
            mounts = [n["ext"] for n in branch if n.get("ext", {}).get("mountSource")]
            assert len(mounts) == (2 if key == "ambiguous" else 1)
            assert all(m["mountSource"] == "ambiguous" and m["mountCandidates"] == count for m in mounts), mounts
        for title in ("First", "Second", "Back", "Front", "Extra"):
            native, = [n for n in nodes if n.get("text") == title]
            assert native["origin"] == "uikit"
        scroll_mount, = [n for n in nodes if n.get("ext", {}).get("mountSource") == "layout"
                         and scroll in walk([n])]
        assert any(n.get("text") == "Scroll title" for n in walk([scroll_mount]))

        page, = snapshot["pages"]
        expand(f"@{page['id']}", by_id[page["rootId"]])
        found = muse("find", "--id", "outer", *target)
        match, = found["matches"]
        assert found["snapshotId"] == view["snapshotId"] and found["snapshotPath"] == view["snapshotPath"]
        assert match["ref"] == f"@{outer['id']}"
        expand(match["ref"], outer)

        def frozen():
            expand(f"@{field['id']}", field)
            expand(f"@{toggle['id']}", toggle)

        state = field["text"], toggle["state"]["checked"]
        print("Mixed", view["snapshotId"], len(nodes), "nodes", len(pages), "pages", state, flush=True)
        return ids, state, frozen

    ids, state, frozen = read()
    assert state == ("Draft", False)
    for expected in (("Edited", True), ("Draft", False)):
        os.kill(pid, signal.SIGUSR1)
        frozen()
        next_ids, state, frozen = read()
        assert next_ids[0] == ids[-1] + 1 and state == expected
        ids = next_ids


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with running_app(device, "Mixed") as (bundle, pid):
        with muse_cli() as muse:
            wait_app(muse, device, bundle, pid)
            lock = muse("lock", "-d", device)["lockId"]
            try:
                verify(muse, ("--app", bundle, "--lock", lock), pid)
            finally:
                muse("unlock", "--lock", lock)
        verify_rpc(device, bundle, pid)

    with running_app(device, "Mixed", debug_mask=0) as (bundle, pid), muse_cli() as muse:
        wait_app(muse, device, bundle, pid)
        lock = muse("lock", "-d", device)["lockId"]
        try:
            target = ("--app", bundle, "--lock", lock)
            for args in (("tree", "--format", "json"), ("find", "--id", "save")):
                error = muse(*args, *target, exit_code=6)
                assert error["code"] == "UNSUPPORTED" and "SwiftUI debug records unavailable" in error["message"]
            print("No partial UIKit snapshot", flush=True)
        finally:
            muse("unlock", "--lock", lock)


if __name__ == "__main__":
    main()
