import errno
import json
import os
import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from startup import HERE, build, output

CLI = HERE.parents[1] / "packages/cli/dist/bin.mjs"


def parse_snapshot(yaml):
    return json.loads(subprocess.check_output(["node", HERE.parent / "snapshot.ts"], input=yaml, text=True))


def check_json_snapshot(args, stdout):
    if args[0] in ("tree", "find"):
        subprocess.run(["node", HERE.parent / "snapshot.ts", "--json", *args], input=stdout, text=True, check=True)


def raw_tree_output(args):
    if args[0] != "tree":
        return False
    if "--format" in args:
        return args[args.index("--format") + 1] != "json"
    return "--format=json" not in args


@contextmanager
def muse_cli(*, verify_snapshots=True, command=("node", CLI)):
    with tempfile.TemporaryDirectory(prefix="muse-ios-", dir="/tmp") as home:
        env = dict(os.environ, MUSE_HOME=home)
        for key in ("MUSE_DEVICE", "MUSE_APP", "MUSE_LOCK"):
            env.pop(key, None)

        def muse(*args, exit_code=0):
            result = subprocess.run([*command, *args], env=env, stdout=subprocess.PIPE, text=True)
            assert result.returncode == exit_code, (args, result.returncode, result.stdout)
            if exit_code == 0 and raw_tree_output(args):
                return result.stdout
            body = json.loads(result.stdout)
            assert body["ok"] == (exit_code == 0), body
            if body["ok"] and verify_snapshots:
                check_json_snapshot(args, result.stdout)
            return body["data"] if body["ok"] else body["error"]

        def start(*args):
            return subprocess.Popen([*command, *args], env=env, stdout=subprocess.PIPE, text=True)

        muse.start = start
        try:
            yield muse
        finally:
            muse("daemon", "stop")


@contextmanager
def running_app(device, host, *arguments, debug_mask=None):
    app, bundle = build(host, "debug", check_startup=False)
    output("xcrun", "simctl", "install", device, app)
    env = os.environ.copy()
    env.pop("SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG", None)
    if debug_mask is not None:
        env["SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG"] = str(debug_mask)
    launch = subprocess.check_output([
        "xcrun", "simctl", "launch", "--terminate-running-process", device, bundle, *arguments
    ], env=env, text=True).strip()
    try:
        app_id, pid = launch.rsplit(": ", 1)
        assert app_id == bundle, launch
        yield bundle, int(pid)
    finally:
        output("xcrun", "simctl", "terminate", device, bundle)


def wait_app(muse, device, bundle, pid, *, foreground=True):
    deadline = time.monotonic() + 30
    while True:
        apps = muse("apps", "-d", device)["apps"]
        entries = [app for app in apps if app["appId"] == bundle]
        if pid is None and not entries:
            return
        if pid is not None and entries:
            assert len(entries) == 1, entries
            app = entries[0]
            assert app["pid"] == pid and app["deviceId"] == device, app
            assert app["target"] == f"{device}/{bundle}" and app["platform"] == "ios", app
            if app["foreground"] == foreground:
                return app
        if time.monotonic() >= deadline:
            raise AssertionError((device, bundle, pid, apps))
        time.sleep(0.25)


def walk(nodes):
    for node in nodes:
        yield node
        yield from walk(node.get("children", []))


def verify_snapshot(muse, bundle, lock):
    target = ("--app", bundle, "--lock", lock)
    yaml = muse("tree", "--format", "yaml", *target)
    view = parse_snapshot(yaml)
    path = Path(view["snapshotPath"])
    full = json.loads(path.read_text())
    assert full["snapshotId"] == view["snapshotId"] and full["capturedAt"] > 0, full
    assert "hasWindowFocus" not in view and "hasWindowFocus" not in full["screen"]
    assert full["screen"]["unit"] == "px" and "truncated" not in full, full

    nodes = list(walk(full["tree"]))
    by_id = {node["id"]: node for node in nodes}
    assert len(by_id) == len(nodes) and all(node["origin"] == "uikit" for node in nodes), nodes
    page, = full["pages"]
    assert page["simpleName"] == "UIViewController" and page["id"] not in by_id, page
    root = by_id[page["rootId"]]
    page_ref = f"@{page['id']}"
    assert view["pages"] == [f"UIViewController {page_ref} [root=@{root['id']}]"], view
    assert f"{root['simpleName']} @{root['id']}" in yaml, yaml

    found = muse("find", "--id", "save", *target)
    match, = found["matches"]
    button, = [node for node in walk([root]) if node.get("testId") == "save"]
    assert button["simpleName"] == match["className"] == "UIButton", button
    assert button["text"] == match["text"] == "Save" and match["testId"] == "save", match
    assert button["state"]["enabled"] and button["bounds"]["width"] > 0 and button["bounds"]["height"] > 0, button
    ref = match["ref"]
    assert ref == f"@{button['id']}" and f"UIButton {ref} [" in yaml and 'id="save"' in yaml, yaml
    for reference, expected in ((ref, button), (page_ref, root)):
        expanded = muse("tree", reference, "--full", "--format", "json", *target)
        assert expanded["tree"] == [expected] and "pages" not in expanded, expanded
        assert expanded["screen"] == full["screen"], expanded
        assert expanded["snapshotId"] == found["snapshotId"] == view["snapshotId"], expanded
        assert expanded["snapshotPath"] == found["snapshotPath"] == view["snapshotPath"], expanded
    assert json.loads(path.read_text()) == full and list(path.parent.glob("tree-*.json")) == [path], path
    print(yaml, "find", match, "expanded", ref, page_ref, "nodes", len(nodes), flush=True)


def verify_swiftui(muse, bundle, lock):
    target = ("--app", bundle, "--lock", lock)
    yaml = muse("tree", "--format", "yaml", *target)
    view = parse_snapshot(yaml)
    full = json.loads(Path(view["snapshotPath"]).read_text())
    assert full["snapshotId"] == view["snapshotId"] and "truncated" not in full
    nodes = list(walk(full["tree"]))
    items = nodes + list(walk(full["pages"]))
    assert len({item["id"] for item in items}) == len(items)
    sample, = [n for n in nodes if n["simpleName"] == "SwiftUISample"]
    contents = list(walk([sample]))
    assert all(n["origin"] == "swiftui" for n in contents)
    title, = [n for n in contents if n.get("testId") == "heading"]
    heading, = [n for n in walk([title]) if n.get("text") == "SwiftUI page"]
    assert heading["label"] == "Page heading", heading
    buttons = [n for n in contents if "click" in n["actions"]]
    assert len(buttons) == 2
    labels = set()
    for button in buttons:
        assert button["role"] == "button"
        assert button.get("testId") == (None if button["state"]["enabled"] else "save")
        label, = [n for n in walk([button]) if n.get("text") == "Save"]
        labels.add(f"@{label['id']}")
        assert label["state"]["enabled"] == button["state"]["enabled"]
        assert label["bounds"]["width"] > 0 and label["bounds"]["height"] > 0
        row, = [line for line in yaml.splitlines() if f" @{button['id']} [" in line]
        assert "click" in row and ("disabled" in row) != button["state"]["enabled"], row
    assert len(labels) == 2
    found = muse("find", "Save", "--exact", *target)
    expected = {
        f"@{n['id']}" for n in nodes
        if any(n.get(field) == "Save" for field in ("text", "hint", "label", "value"))
    }
    refs = [match["ref"] for match in found["matches"]]
    assert labels <= set(refs) == expected and len(refs) == len(expected), found
    match, = muse("find", "--id", "save", *target)["matches"]
    disabled, = [button for button in buttons if not button["state"]["enabled"]]
    expanded = muse("tree", match["ref"], "--full", "--format", "json", *target)
    assert expanded["tree"] == [disabled]
    assert expanded["snapshotId"] == found["snapshotId"] == view["snapshotId"]
    assert expanded["snapshotPath"] == found["snapshotPath"] == view["snapshotPath"]
    print(yaml, "SwiftUI labels", sorted(labels), "disabled", match["ref"], flush=True)


def verify_swiftui_failures(muse, device):
    for mask, exit_code, code, reason in (
        (0, 6, "UNSUPPORTED", "SwiftUI debug records unavailable"),
        (31, 6, "UNSUPPORTED", "SwiftUI debug environment unavailable"),
        (55, 6, "UNSUPPORTED", "Unrecognized SwiftUI debug layout"),
        (35, 1, "INTERNAL", "SwiftUI snapshot merge failed"),
    ):
        with running_app(device, "SwiftUI", debug_mask=mask) as (bundle, pid):
            wait_app(muse, device, bundle, pid)
            lock = muse("lock", "-d", device)["lockId"]
            try:
                target = ("--app", bundle, "--lock", lock)
                error = muse("tree", "--format", "json", *target, exit_code=exit_code)
                assert error["code"] == code and reason in error["message"], error
                print("SwiftUI mask", mask, error, flush=True)
            finally:
                muse("unlock", "--lock", lock)
        wait_app(muse, device, bundle, None)


def verify_session(muse, device, host):
    with running_app(device, host) as (bundle, pid):
        devices = muse("devices")["devices"]
        assert any(d["id"] == device and d["platform"] == "ios" for d in devices), devices
        app = wait_app(muse, device, bundle, pid)
        print("apps", app, flush=True)
        assert app["modules"] == ["ui"], app
        assert wait_app(muse, device, bundle, pid) == app

        lock = muse("lock", "-d", device)["lockId"]
        try:
            if host == "UIKit":
                verify_snapshot(muse, bundle, lock)
            else:
                verify_swiftui(muse, bundle, lock)
        finally:
            muse("unlock", "--lock", lock)

        if host == "UIKit":
            before = muse("daemon", "status")
            # Waiting past the first ping and its timeout without triggering app discovery.
            time.sleep(16)
            after = muse("daemon", "status")
            assert before["pid"] == after["pid"] and before["apps"] == after["apps"] > 0, (before, after)
            print("heartbeat", after, flush=True)
    wait_app(muse, device, bundle, None)
    print("disconnected", bundle, pid, flush=True)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    with muse_cli() as muse:
        verify_session(muse, device, "UIKit")
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as occupied:
            # Reserve the first port without accepting a connection from mused.
            try:
                occupied.bind(("127.0.0.1", 27100))
            except OSError as error:
                if error.errno != errno.EADDRINUSE:
                    raise
            verify_session(muse, device, "SwiftUI")
        verify_swiftui_failures(muse, device)


if __name__ == "__main__":
    main()
