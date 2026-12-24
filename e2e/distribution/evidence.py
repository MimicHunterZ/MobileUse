"""Validation shared by the local acceptance runner and release gate."""
import hashlib
import json
import re

HOSTS = ("android", "flutter-android", "ios", "cocoapods-ios", "flutter-ios")
CHECKS = "build isolation skill devices apps lock tree find locate eval tap callback unlock uninstall".split()


def digest_path(path):
    if path.is_file():
        with path.open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()
    files = {p.relative_to(path).as_posix(): digest_path(p) for p in sorted(path.rglob("*")) if p.is_file()}
    if not files:
        raise ValueError(f"Missing product {path}")
    return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def header(manifest, digest):
    version = manifest["version"]
    return dict(schema=2, commit=manifest["commit"], version=version, manifestSha256=digest,
                tarballSha256=manifest["sha256"][f"mimichunterz-mobileuse-{version}.tgz"])


def validate(record, manifest, digest):
    expected = header(manifest, digest)
    if not isinstance(record, dict) or any(record.get(k) != v for k, v in expected.items()):
        raise ValueError("Acceptance does not match the candidate")
    hosts = record.get("hosts")
    if not isinstance(hosts, dict) or set(hosts) != set(HOSTS):
        raise ValueError("Missing or unexpected host")
    for name, host in hosts.items():
        if not isinstance(host, dict) or host.get("revision") != expected["commit"]:
            raise ValueError(f"Wrong {name} revision")
        checks = host.get("checks")
        if not isinstance(checks, dict) or set(checks) != set(CHECKS) or any(v is not True for v in checks.values()):
            raise ValueError(f"Incomplete {name} acceptance")
        for key in ("debugSha256", "releaseSha256", "lockSha256"):
            if not isinstance(host.get(key), str) or not re.fullmatch("[a-f0-9]{64}", host[key]):
                raise ValueError(f"Invalid {name} {key}")
        if host["debugSha256"] == host["releaseSha256"]:
            raise ValueError(f"Identical {name} builds")
