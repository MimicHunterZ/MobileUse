import json
import os
import subprocess
import time
from pathlib import Path

from session import muse_cli, wait_app, walk
from startup import BUILD, TARGET, build, output


def measure_snapshot(muse, target, trace, index, frame):
    start = time.monotonic_ns()
    view = muse("tree", "--format", "json", *target)
    cli = time.monotonic_ns() - start
    full = json.loads(Path(view["snapshotPath"]).read_text())
    assert view["snapshotId"] == full["snapshotId"] and "truncated" not in full
    assert view["screen"] == full["screen"] and full["screen"]["unit"] == "px"
    nodes = list(walk(full["tree"]))
    rows = [n["text"] for n in nodes if n.get("text", "").startswith("Row ")]
    assert f"Row 0 · {frame}" in rows, rows
    if frame:
        assert len(rows) == 8, rows
    else:
        assert 8 < len(rows) < 10_000, rows
    records = [line.split() for line in trace.read_text().splitlines()
               if line.startswith(("capture ", "encode "))]
    assert len(records) == 2 * (index + 1), records
    capture, main = records[-2]
    encode, worker, size, peak = records[-1]
    assert (capture, encode) == ("capture", "encode")
    return dict(snapshot=full["snapshotId"], nodes=len(nodes), rows=len(rows), cliNs=cli,
                mainNs=int(main), encodeNs=int(worker), frameBytes=int(size), maxRSS=int(peak))


def render(trace, started):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if trace.exists():
            for line in trace.read_text().splitlines():
                if line.startswith("render "):
                    _, first, count, seconds, cpu, rss = line.split()
                    return dict(launchMs=(float(first) - started) * 1000, frames=int(count),
                                elapsedMs=float(seconds) * 1000, cpuNs=int(cpu), maxRSS=int(rss))
        time.sleep(0.05)
    raise TimeoutError(trace)


def run(device, folder, bundle, mode, iteration):
    trace = folder / f"{mode}-{iteration}.log"
    trace.write_text("")
    env = os.environ.copy()
    env.pop("SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG", None)
    if mode == "disabled":
        env["SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG"] = "0"
    started = time.time()
    launch = subprocess.check_output([
        "xcrun", "simctl", "launch", f"--stdout={trace}", device, bundle, mode
    ], env=env, text=True)
    pid = int(launch.rsplit(": ", 1)[1])
    try:
        result = render(trace, started)
        assert result["frames"] == (0 if mode == "list" else 180)
        if mode in ("debug", "list") and iteration == 0:
            with muse_cli() as muse:
                wait_app(muse, device, bundle, pid)
                lock = muse("lock", "-d", device)["lockId"]
                target = ("--lock", lock, "--app", bundle)
                try:
                    series = [measure_snapshot(muse, target, trace, i, result["frames"]) for i in range(11)]
                    assert len({item["snapshot"] for item in series}) == len(series)
                    result["captures"] = series
                finally:
                    muse("unlock", "--lock", lock)
        os.kill(pid, 0)
        listener = subprocess.run(["lsof", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN"],
                                  capture_output=True, text=True)
        linked = mode not in ("control", "release")
        assert listener.returncode == (0 if linked else 1) and not listener.stderr, listener
        result.update(mode=mode, listener=linked)
        print(mode, iteration, result, flush=True)
        return result
    finally:
        output("xcrun", "simctl", "terminate", device, bundle)


def main():
    device = os.environ["MUSE_IOS_SIMULATOR"]
    folder = BUILD / "performance" / device
    folder.mkdir(parents=True, exist_ok=True)
    devices = json.loads(output("xcrun", "simctl", "list", "devices", "booted", "-j"))["devices"]
    runtime, name = next((key, d["name"]) for key, entries in devices.items() for d in entries if d["udid"] == device)
    report = dict(runtime=runtime, device=name, target=TARGET, xcode=output("xcodebuild", "-version"),
                  macOS=output("sw_vers", "-productVersion"), cpu=output("sysctl", "-n", "machdep.cpu.brand_string"),
                  appBytes={}, runs=[])
    for variant in ("release", "control", "debug"):
        app, bundle = build("Performance", variant, check_startup=False)
        output("xcrun", "simctl", "install", device, app)
        modes = ("disabled", "debug", "list") if variant == "debug" else (variant,)
        for mode in modes:
            for index in range(1 if mode in ("release", "list") else 3):
                report["runs"].append(run(device, folder, bundle, mode, index))
        for host in ("UIKit", "SwiftUI", "Mixed"):
            demo, _ = build(host, variant, check_startup=False)
            report["appBytes"].setdefault(host, {})[variant] = sum(
                file.stat().st_size for file in demo.rglob("*") if file.is_file()
            )
    path = folder / "results.json"
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    print(path)


if __name__ == "__main__":
    main()
