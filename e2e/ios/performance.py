import json
import os
import re
import subprocess
import time
from pathlib import Path

from session import mobileuse_cli, wait_app, walk
from startup import BUILD, TARGET, build, output


def snapshot_request_id(snapshot_path):
    match = re.fullmatch(r"tree-\d+-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.json", Path(snapshot_path).name)
    assert match, f"Missing request UUID in snapshot path: {snapshot_path}"
    return match.group(1)


def parse_trace(trace, request_id):
    entry = {}
    if not trace.exists():
        return entry
    for line in trace.read_text().splitlines():
        parts = line.split()
        if not parts or parts[0] not in ("capture", "breakdown", "encode", "rpc"):
            continue
        if f"id={request_id}" not in parts[1:]:
            continue
        kind = parts[0]
        assert kind not in entry, (request_id, kind, line)
        fields = dict(token.split("=", 1) for token in parts[1:])
        del fields["id"]
        entry[kind] = fields
    return entry


def wait_trace_record(trace, request_id, timeout=2.0):
    deadline = time.monotonic() + timeout
    while True:
        entry = parse_trace(trace, request_id)
        if "rpc" in entry:
            assert entry["rpc"]["status"] == "ok", (request_id, entry)
            return entry
        if time.monotonic() >= deadline:
            raise AssertionError((request_id, entry))
        time.sleep(0.01)


def measure_snapshot(mobileuse, target, trace, frame):
    start = time.monotonic_ns()
    view = mobileuse("tree", "--format", "json", *target)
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
    req_id = snapshot_request_id(view["snapshotPath"])
    entry = wait_trace_record(trace, req_id)
    assert set(entry) == {"capture", "breakdown", "encode", "rpc"}, (req_id, entry)
    capture = entry["capture"]
    raw_breakdown = entry["breakdown"]
    encode = entry["encode"]
    rpc = entry["rpc"]
    main_ns = int(capture["total"])
    main_wait_ns = int(capture["mainWait"])
    decode_ns = int(rpc["decode"])
    encode_ns = int(encode["duration"])
    rpc_total_ns = int(rpc["total"])
    frame_bytes = int(encode["frameBytes"])
    max_rss = int(encode["maxRSS"])
    providers = {
        key.removeprefix("provider."): int(value)
        for key, value in raw_breakdown.items()
        if key.startswith("provider.")
    }
    breakdown = dict(
        totalNs=int(raw_breakdown["total"]),
        uikitNs=int(raw_breakdown["uikit"]),
        providers=providers,
        swiftuiHosts=int(raw_breakdown["swiftuiHosts"]),
        swiftuiRecords=int(raw_breakdown["swiftuiRecords"]),
        swiftuiMountCount=int(raw_breakdown["swiftuiMountCount"]),
        swiftuiDebugNs=int(raw_breakdown["swiftuiDebug"]),
        swiftuiParseNs=int(raw_breakdown["swiftuiParse"]),
        swiftuiMountsNs=int(raw_breakdown["swiftuiMounts"]),
        swiftuiFreezeNs=int(raw_breakdown["swiftuiFreeze"]),
        pagesNs=int(raw_breakdown["pages"]),
        occlusionNs=int(raw_breakdown["occlusion"]),
        nodes=int(raw_breakdown["nodes"]),
    )
    assert breakdown["totalNs"] == main_ns, (req_id, capture, breakdown)
    assert breakdown["totalNs"] >= (
        breakdown["uikitNs"] + sum(providers.values()) + breakdown["pagesNs"] + breakdown["occlusionNs"]
    ), (req_id, breakdown)
    assert breakdown["swiftuiHosts"] >= 1 and breakdown["swiftuiRecords"] >= 1, (req_id, breakdown)
    assert breakdown["swiftuiMountCount"] >= 0 and "swiftui" in providers, (req_id, breakdown)
    assert providers["swiftui"] >= (
        breakdown["swiftuiDebugNs"]
        + breakdown["swiftuiParseNs"]
        + breakdown["swiftuiMountsNs"]
        + breakdown["swiftuiFreezeNs"]
    ), (req_id, breakdown)
    assert rpc_total_ns >= decode_ns + main_wait_ns + main_ns + encode_ns, (req_id, entry)
    assert breakdown["nodes"] >= len(nodes) and frame_bytes > 4 and max_rss > 0, (req_id, entry)
    return dict(
        snapshot=full["snapshotId"],
        requestId=req_id,
        nodes=len(nodes),
        rows=len(rows),
        cliNs=cli,
        mainNs=main_ns,
        mainWaitNs=main_wait_ns,
        decodeNs=decode_ns,
        encodeNs=encode_ns,
        rpcTotalNs=rpc_total_ns,
        frameBytes=frame_bytes,
        maxRSS=max_rss,
        breakdown=breakdown,
    )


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
            with mobileuse_cli(verify_snapshots=False) as mobileuse:
                wait_app(mobileuse, device, bundle, pid)
                lock = mobileuse("lock", "-d", device)["lockId"]
                target = ("--lock", lock, "--app", bundle)
                try:
                    series = [measure_snapshot(mobileuse, target, trace, result["frames"]) for _ in range(11)]
                    assert len({item["snapshot"] for item in series}) == len(series)
                    result["captures"] = series
                finally:
                    mobileuse("unlock", "--lock", lock)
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
    device = os.environ["MOBILEUSE_IOS_SIMULATOR"]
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
