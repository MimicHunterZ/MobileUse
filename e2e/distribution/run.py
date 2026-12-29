"""Fresh single-host rehearsal. Use accept.py for release evidence."""
import argparse
import os
import tempfile
from pathlib import Path

import android
import flutter
import ios
from evidence import HOSTS, digest_path
from probe import ROOT, VERSION, installed


def run_host(host, device, tarball, repo, url, revision):
    platform = host.split("-")[-1]
    dart = host.startswith("flutter")
    output = ROOT / "artifacts/distribution" / host
    output.mkdir(parents=True, exist_ok=True)
    checks = {}
    flutter_root = None
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="distribution-") as directory:
        root = Path(directory).resolve()
        locks = root / "locks"
        locks.mkdir()
        if host == "android":
            apk = android.build(root, ROOT / "sdk/android", repo, VERSION, locks)
            debug = apk / "debug/view-debug.apk"
            release = apk / "release/view-release.apk"
            product = apk
        elif dart:
            product, flutter_root = flutter.build(root, url, revision, locks, platform, repo)
            debug = product
            release = (debug.with_name("app-release.apk") if platform == "android"
                       else debug.parents[1] / "iphoneos/Runner.app")
        else:
            product = debug = ios.build(root, url, revision, locks, pods=host == "cocoapods-ios")
            release = debug.parents[1] / "Release-iphonesimulator/Host.app"
        lock, = locks.iterdir()
        record = dict(revision=revision, debugSha256=digest_path(debug), releaseSha256=digest_path(release),
                      lockSha256=digest_path(lock), checks=checks)
        print(host, record)
        checks.update(build=True, isolation=True)
        with installed(root, locks, tarball, checks, flutter_root) as mobileuse:
            selected, = [d for d in mobileuse("devices")["devices"] if d["id"] == device]
            assert selected["state"] == "online" and selected["platform"] == platform
            driver = android if platform == "android" else ios
            driver.run(mobileuse, device, product, dart)
        checks["uninstall"] = True
        for path in locks.iterdir():
            (output / path.name).write_bytes(path.read_bytes())
    print("PASS", host, device)
    return record


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    os.environ.setdefault("ANDROID_HOME", str(Path.home() / "Library/Android/sdk"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host", choices=HOSTS)
    parser.add_argument("device")
    parser.add_argument("--repo", type=Path, default=ROOT / "sdk/android/build/central")
    parser.add_argument("--tarball", type=Path, default=ROOT / f"artifacts/npm/mimichunterz-mobileuse-{VERSION}.tgz")
    parser.add_argument("--url")
    parser.add_argument("--revision")
    args = parser.parse_args()
    if args.host != "android" and not (args.url and args.revision):
        parser.error("Git hosts require --url and --revision")
    run_host(args.host, args.device, args.tarball, args.repo, args.url, args.revision)
