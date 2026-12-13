import json
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path

from interactions import SCENES, predictions
from session import YAML, muse_cli, wait_app, walk
from startup import BUILD, HERE, build, output

QUERIES = {
    "mixed": "--id submit", "transform": "--id clipped", "profile": "--id a21-merged",
    "nested": "--id a07-inner", "state": "--id a16-action", "lazy": "--id a23-list",
    "scroll": "末尾原生节点 --exact", "sheet": "打开弹窗 --exact", "focus": "alice --exact",
    "geometry": "--id compound", "overlay": "--id a29-under", "layers": "--id lowered",
    "regions": "孔洞下方 --exact", "shapes": "--id 菱形-base", "gestures": "--id sequence",
}
CHANGES = {"state", "lazy", "scroll", "sheet", "focus"}


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2))


def capture(device, folder, muse, target, scene, key):
    yaml = muse("tree", *target)
    (folder / f"{key}.yaml").write_text(yaml)
    view = json.loads(subprocess.check_output([YAML, "--single", "--strict", "--json"], input=yaml, text=True))
    path = Path(view["snapshotPath"])
    saved = folder / f"{key}.json"
    shutil.copyfile(path, saved)
    output("xcrun", "simctl", "io", device, "screenshot", folder / f"{key}.png")
    full = json.loads(saved.read_text())
    assert full["snapshotId"] == view["snapshotId"] and "truncated" not in full
    assert full["screen"]["unit"] == "px" and full["screen"]["scale"] > 1
    nodes = list(walk(full["tree"]))
    pages = list(walk(full["pages"]))
    by_id = {node["id"]: node for node in nodes}
    ids = {n["id"] for n in nodes + pages}
    assert pages and len(ids) == len(nodes) + len(pages)
    assert all(int(ref) in ids for ref in re.findall(r"@(\d+)", yaml))

    def query(*args):
        result = muse(*args, *target)
        for field in ("snapshotId", "snapshotPath"):
            assert result[field] == view[field]
        return result

    def expand(ref, node):
        expanded = query("tree", ref, "--full", "--format", "json")
        assert expanded["tree"] == [node] and "pages" not in expanded
        assert expanded["screen"] == full["screen"]
        return expanded

    args = QUERIES[scene].split()
    found = query("find", *args)
    match, = found["matches"]
    ref = match["ref"]
    node = by_id[int(ref[1:])]
    assert node["testId" if args[0] == "--id" else "text"] == args[1 if args[0] == "--id" else 0]
    cli = dict(query=args, find=found, expanded={ref: expand(ref, node)})
    for page in pages:
        ref = f"@{page['id']}"
        cli["expanded"][ref] = expand(ref, by_id[page["rootId"]])
    assert path.read_bytes() == saved.read_bytes()
    write(folder / f"{key}.cli.json", cli)
    print(device, key, full["snapshotId"], match["ref"], len(pages), "pages", flush=True)


def collect(device, folder):
    apps = {host: build(host, "debug", check_startup=False) for host in ("Review", "Interactions")}
    sim = ("xcrun", "simctl")
    for app, _ in apps.values():
        output(*sim, "install", device, app)
    env = os.environ.copy()
    env.pop("SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG", None)
    with muse_cli() as muse:
        current, = [d for d in muse("devices")["devices"] if d["id"] == device]
        write(folder / "environment.json", dict(
            device=current, xcode=output("xcodebuild", "-version"), minOS="15.0",
            system=output("sw_vers", "-productVersion"), revision=output("git", "rev-parse", "HEAD"),
            command=f"MUSE_IOS_SIMULATOR={device} python3 -B e2e/ios/review.py"
        ))
        lock = muse("lock", "-d", device)["lockId"]
        try:
            for scene in QUERIES:
                _, bundle = apps["Interactions" if scene in SCENES else "Review"]
                target = ("--app", bundle, "--lock", lock)
                launch = subprocess.check_output([*sim, "launch", "--terminate-running-process",
                                                  device, bundle, "-scenario", scene], env=env, text=True)
                pid = int(launch.rsplit(": ", 1)[1])
                try:
                    wait_app(muse, device, bundle, pid)
                    capture(device, folder, muse, target, scene, scene)
                    if scene in CHANGES:
                        os.kill(pid, signal.SIGUSR1)
                        time.sleep(1)
                        capture(device, folder, muse, target, scene, scene + "-after")
                finally:
                    output(*sim, "terminate", device, bundle)
                wait_app(muse, device, bundle, None)
        finally:
            muse("unlock", "--lock", lock)


def check_interactions(evidence):
    log = evidence / "run.log"
    if not log.exists() or "** TEST SUCCEEDED **" not in log.read_text():
        raise RuntimeError(f"缺少成功的 XCUITest 运行记录，检查 {log}")
    points = evidence / "points.json"
    results = evidence / "touch.json"
    if not points.exists() or not results.exists() or results.stat().st_mtime < points.stat().st_mtime:
        raise RuntimeError(f"独立输入记录不完整，检查 {evidence}")


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    folder = BUILD / "review" / device
    folder.mkdir(parents=True, exist_ok=True)
    evidence = BUILD / "interactions" / device
    check_interactions(evidence)
    try:
        collect(device, folder)
    except Exception as error:
        raise RuntimeError(f"CLI 采集或展开失败，检查 {folder}") from error
    if predictions(folder) != json.loads((evidence / "points.json").read_text()):
        raise RuntimeError(f"新快照的输入计划与独立测试不匹配，检查 {folder} 和 {evidence}")
    subprocess.run(["node", HERE / "review.mjs", folder, evidence], check=True)


if __name__ == "__main__":
    main()
