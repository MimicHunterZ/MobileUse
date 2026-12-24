"""Run #109 on a clean checkout. Only the complete matrix can produce release evidence."""
import argparse
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

import evidence
from probe import ROOT

sys.path.insert(0, str(ROOT / "scripts"))
import release


def accept(args, output, run_host):
    output.parent.mkdir(parents=True, exist_ok=True)
    output.unlink(missing_ok=True)
    release.check_commit(args.commit)
    manifest = release.verify(release.CANDIDATE, args.commit, args.digest)
    if not any(name.startswith("central/") for name in manifest["sha256"]):
        raise ValueError("Missing local Maven candidate")
    record = evidence.header(manifest, args.digest)
    record["hosts"] = {}
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="p5-candidate-") as temp:
        # Use only inventoried bytes, even when the source directory has extra files.
        candidate = Path(temp) / "candidate"
        for name in manifest["sha256"]:
            dest = candidate / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(release.CANDIDATE / name, dest)
            if evidence.digest_path(dest) != manifest["sha256"][name]:
                raise ValueError(f"Changed candidate file {name}")
        for host in evidence.HOSTS:
            device = args.android if host.endswith("android") else args.ios
            record["hosts"][host] = run_host(host, device, candidate / release.TARBALL,
                                             candidate / "central", args.url, args.commit)
    release.check_commit(args.commit)
    release.verify(release.CANDIDATE, args.commit, args.digest)
    evidence.validate(record, manifest, args.digest)
    with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, delete=False) as stream:
        json.dump(record, stream, indent=2, sort_keys=True)
    os.replace(stream.name, output)
    print(output, evidence.digest_path(output))


if __name__ == "__main__":
    from run import run_host
    if not __debug__:
        raise RuntimeError("Assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("commit", "digest", "android", "ios", "url"):
        parser.add_argument("--" + flag, required=True)
    os.chdir(ROOT)
    os.environ.setdefault("ANDROID_HOME", str(Path.home() / "Library/Android/sdk"))
    accept(parser.parse_args(), ROOT / "artifacts/distribution/acceptance.json", run_host)
