"""Build a release inventory, inspect public channels, or publish one accepted candidate."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "sdk/android/central"))
import bundle

sys.path.insert(0, str(ROOT / "e2e/distribution"))
import evidence

VERSION = bundle.VERSION
PACKAGE = "@mimichunterz/mobileuse"
TARBALL = f"mimichunterz-mobileuse-{VERSION}.tgz"
GITHUB = "MimicHunterZ/MobileUse"
REGISTRY = "https://registry.npmjs.org"
CENTRAL = "https://repo.maven.apache.org/maven2"
CANDIDATE = ROOT / "artifacts/candidate"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def dist_tag(version):
    match = re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-(beta|rc)\.(?:0|[1-9]\d*))?", version)
    require(match, "Invalid VERSION")
    return match[1] or "latest"


def notes(source, version):
    sections = re.split(r"^##[ \t]+([^\n]+)\n", source, flags=re.M)
    titles = [version, f"v{version}", f"[{version}]", f"[v{version}]"]
    matches = [body.strip() for title, body in zip(sections[1::2], sections[2::2])
               if title.split() and title.split()[0] in titles]
    require(len(matches) == 1 and matches[0], "Expected one nonempty CHANGELOG section")
    return matches[0]


def check_commit(sha):
    require(re.fullmatch("[a-f0-9]{40}", sha), "Specify the full accepted commit")
    require(subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip() == sha,
            "HEAD differs from accepted commit")
    require(not subprocess.check_output(["git", "status", "--porcelain"]), "Dirty checkout")
    subprocess.run(["node", "scripts/version.ts", "--check"], check=True)


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def inventory(directory, sha):
    tgz = directory / TARBALL
    with tarfile.open(tgz, "r:gz") as archive:
        package = json.load(archive.extractfile("package/package.json"))
    require((package["name"], package["version"]) == (PACKAGE, VERSION), "Wrong npm package")
    require(package.get("publishConfig", {}) in ({}, {"access": "public"}), "Unexpected publishConfig")
    files = {TARBALL: sha256(tgz.read_bytes())}
    repo = directory / "central"
    for path in bundle.artifacts(repo) if repo.exists() else ():
        digest = sha256(path.read_bytes())
        require(Path(f"{path}.sha256").read_text().strip() == digest, f"Checksum mismatch: {path}")
        files[str(path.relative_to(directory))] = digest
    return {"commit": sha, "version": VERSION, "distTag": dist_tag(VERSION), "sha256": files}


def stage(directory, sha, tarball, repo=None):
    directory.mkdir(parents=True)
    shutil.copyfile(tarball, directory / TARBALL)
    for path in bundle.artifacts(repo) if repo else ():
        target = directory / "central" / path.relative_to(repo)
        target.parent.mkdir(parents=True, exist_ok=True)
        for suffix in ("", ".md5", ".sha1", ".sha256", ".sha512"):
            shutil.copyfile(f"{path}{suffix}", f"{target}{suffix}")
    data = json.dumps(inventory(directory, sha), sort_keys=True, indent=2).encode() + b"\n"
    if repo:
        # Validate the staged bytes once. Later consumers verify them against the approved digest.
        bundle.check_repository(directory / "central")
    (directory / "manifest.json").write_bytes(data)
    return sha256(data)


def build(sha):
    require(not CANDIDATE.exists(), "Preserve the previous candidate outside artifacts/candidate first")
    with tempfile.TemporaryDirectory() as tmp:
        tarball = Path(tmp) / TARBALL
        subprocess.run(["pnpm", "--filter", PACKAGE, "run", "pack:local", tmp], check=True)
        subprocess.run(["node", "scripts/npm-check.ts", tarball], check=True)
        repo = Path(tmp) / "central"
        subprocess.run(["./gradlew", f"-PcentralStaging={repo}", "stageCentral"],
                       cwd=ROOT / "sdk/android", check=True)
        check_commit(sha)
        digest = stage(CANDIDATE, sha, tarball, repo)
        manifest = verify(CANDIDATE, sha, digest)
        count = sum(name.startswith("central/") for name in manifest["sha256"])
        print(f"Verified {count} Maven files for {VERSION}", flush=True)
        return digest


def verify(directory, sha, digest):
    data = (directory / "manifest.json").read_bytes()
    require(sha256(data) == digest, "Unapproved manifest digest")
    manifest = json.loads(data)
    require(manifest == inventory(directory, sha), "Candidate mismatch")
    return manifest


def accepted(directory, sha, digest, acceptance_digest):
    manifest = verify(directory, sha, digest)
    require(any(name.startswith("central/") for name in manifest["sha256"]), "Missing local Maven candidate")
    record = directory.parent / "distribution/acceptance.json"
    require(record.is_file() and not record.is_symlink(), "Missing P5 acceptance")
    data = record.read_bytes()
    require(sha256(data) == acceptance_digest, "Unapproved P5 acceptance digest")
    evidence.validate(json.loads(data), manifest, digest)


def publish_snapshot(args):
    with tempfile.TemporaryDirectory(prefix="mobileuse-release-") as tmp:
        directory = Path(tmp) / "candidate"
        directory.mkdir()
        for name in (TARBALL, "manifest.json"):
            shutil.copyfile(CANDIDATE / name, directory / name)
        shutil.copytree(CANDIDATE / "central", directory / "central", symlinks=True)
        record = CANDIDATE.parent / "distribution/acceptance.json"
        require(record.is_file() and not record.is_symlink(), "Missing P5 acceptance")
        target = Path(tmp) / "distribution/acceptance.json"
        target.parent.mkdir()
        shutil.copyfile(record, target)
        for path in Path(tmp).rglob("*"):
            require(not path.is_symlink(), "Unexpected symlink in candidate")
            if path.is_file():
                path.chmod(0o400)
        accepted(directory, args.commit, args.digest, args.acceptance_digest)
        print(args.commit, VERSION, args.digest, args.acceptance_digest, flush=True)
        run_channel(args.channel, directory, args.commit, "publish")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("Unexpected registry redirect")


def read_public(url):
    try:
        with build_opener(NoRedirect).open(url, timeout=30) as response:
            return response.read()
    except HTTPError as exc:
        if exc.code != 404:
            raise
        return None


def npm_exists(directory, sha):
    raw = read_public(f"{REGISTRY}/@mimichunterz%2fmobileuse")
    if raw is None:
        return False
    metadata = json.loads(raw)
    tag = dist_tag(VERSION)
    if VERSION not in metadata["versions"]:
        current = metadata["dist-tags"].get(tag)
        if current:
            require(dist_tag(current) == tag and
                    tuple(map(int, re.findall(r"\d+", current))) < tuple(map(int, re.findall(r"\d+", VERSION))),
                    f"Refusing to move {tag} backwards")
        return False
    package = metadata["versions"][VERSION]
    expected = (directory / TARBALL).read_bytes()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(expected).digest()).decode()
    require((package["name"], package["version"], package["dist"]["integrity"]) ==
            (PACKAGE, VERSION, integrity), "Conflicting npm version")
    tarball = package["dist"]["tarball"]
    url = urlsplit(tarball)
    require(url.scheme == "https" and url.netloc == "registry.npmjs.org"
            and url.path.startswith(f"/{PACKAGE}/-/") and not url.query and not url.fragment,
            "Untrusted npm tarball URL")
    require(read_public(tarball) == expected, "Public tarball mismatch")
    require(metadata["dist-tags"].get(tag) == VERSION, f"Check npm dist-tag {tag} manually")
    return True


class PartialPublication(ValueError):
    """Some Central files have propagated. Never upload over them."""


def central_exists(directory, sha):
    repo = directory / "central"
    paths = list(bundle.artifacts(repo))
    found = 0
    for path in paths:
        data = read_public(f"{CENTRAL}/{path.relative_to(repo)}")
        if data is not None:
            require(data == path.read_bytes(), f"Conflicting Central file: {path.name}")
            found += 1
    if 0 < found < len(paths):
        raise PartialPublication(f"Central has {found}/{len(paths)} files. Check Portal and retry verification")
    return found > 0


def tag_exists(directory, sha):
    ref = f"refs/tags/v{VERSION}"
    output = subprocess.check_output(["git", "ls-remote", f"https://github.com/{GITHUB}.git",
                                      ref, ref + "^{}"], text=True)
    refs = {name: value for value, name in (line.split() for line in output.splitlines())}
    if not refs:
        return False
    require(refs.get(ref + "^{}", refs.get(ref)) == sha, "Conflicting Git tag")
    return True


def publish_npm(directory, sha):
    subprocess.run(["npm", "publish", str(directory / TARBALL), "--ignore-scripts",
                    "--access=public", f"--registry={REGISTRY}", f"--@mimichunterz:registry={REGISTRY}",
                    "--tag", dist_tag(VERSION)], check=True)


def publish_tag(directory, sha):
    subprocess.run(["gh", "api", "--method", "POST", f"repos/{GITHUB}/git/refs",
                    "-f", f"ref=refs/tags/v{VERSION}", "-f", f"sha={sha}"], check=True)


def central_state():
    state = Path(os.environ.get("CENTRAL_STATE_DIR", ""))
    require(state.is_absolute() and state.is_dir() and not state.resolve().is_relative_to(ROOT),
            "Mount the shared persistent CENTRAL_STATE_DIR before uploading")
    require(not (state / VERSION).exists(), "Previous upload recorded. Check Portal before retrying")
    return state


def publish_central(directory, sha):
    state = central_state()
    token = os.environ["CENTRAL_TOKEN"]
    key = os.environ["SIGNING_FINGERPRINT"]
    require(token and re.fullmatch("[a-fA-F0-9]{40}|[a-fA-F0-9]{64}", key), "Check Central credentials")
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "bundle.zip"
        env = dict(os.environ)
        env.pop("CENTRAL_TOKEN", None)
        private_key = env.pop("SIGNING_KEY", "")
        password = env.pop("SIGNING_PASSWORD", "")
        if env.get("GITHUB_ACTIONS"):
            require(private_key, "Missing signing key")
            env["GNUPGHOME"] = tmp
            subprocess.run(["gpg", "--batch", "--quiet", "--import"], input=private_key,
                           text=True, env=env, check=True)
        try:
            if env.get("GITHUB_ACTIONS") and password:
                subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase-fd", "0",
                                "--local-user", key, "--output", "-", "--detach-sign", directory / "manifest.json"],
                               input=password.encode(), stdout=subprocess.DEVNULL, env=env, check=True)
            subprocess.run([sys.executable, "-B", bundle.__file__, directory / "central", target,
                            "--key", key], check=True, env=env)
        finally:
            if env.get("GITHUB_ACTIONS"):
                subprocess.run(["gpgconf", "--kill", "gpg-agent"], env=env, check=True)
        boundary = uuid4().hex
        data = (f'--{boundary}\r\nContent-Disposition: form-data; name="bundle"; filename="bundle.zip"\r\n'
                'Content-Type: application/zip\r\n\r\n').encode() + target.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
        request = Request("https://central.sonatype.com/api/v1/publisher/upload?publishingType=AUTOMATIC",
                          data=data, headers={"Authorization": f"Bearer {token}",
                                              "Content-Type": f"multipart/form-data; boundary={boundary}"})
        upload_once(request, sha, state)


def upload_once(request, sha, state):
    # The exclusive marker survives timeouts, cancelled jobs and lost responses.
    marker = state / VERSION
    with marker.open("x") as log:
        log.write(f"{sha} upload started\n")
        log.flush()
        os.fsync(log.fileno())
        with urlopen(request, timeout=120) as response:
            deployment = response.read().decode()
            log.write(deployment + "\n")
            print("Central deployment:", deployment, flush=True)


def run_channel(channel, directory, sha, mode):
    channels = {"npm": (npm_exists, publish_npm), "tag": (tag_exists, publish_tag),
                "central": (central_exists, publish_central)}
    exists, publish = channels[channel]
    if exists(directory, sha):
        print(channel, "verified, skipping")
        return
    if mode == "inspect":
        if channel == "central" and os.environ.get("CENTRAL_STATE_DIR"):
            central_state()
        print(channel, "absent")
        return
    require(mode == "publish", f"{channel} is not publicly available")
    for name, (probe, _) in channels.items():
        if name != channel:
            present = probe(directory, sha)
            # Local publishing checks the persistent upload record.
            if name == "central" and not present and (
                os.environ.get("CENTRAL_STATE_DIR") or not os.environ.get("GITHUB_ACTIONS")
            ):
                central_state()
            print(name, "verified" if present else "absent")
    publish(directory, sha)
    # npm can accept a package several minutes before its public metadata appears.
    attempts, interval = {"central": (20, 60), "npm": (40, 15), "tag": (6, 5)}[channel]
    for _ in range(attempts):
        time.sleep(interval)
        try:
            visible = exists(directory, sha)
        except PartialPublication as pending:
            print(pending, flush=True)
            continue
        if visible:
            print(channel, "published and verified")
            return
    raise RuntimeError("Publication pending. Check the channel before retrying")


def tagged_release(channel, sha, digest, *, preflight=False):
    """GitHub-hosted tag releases consume the artifact from the build job of this run."""
    require(os.environ.get("GITHUB_REPOSITORY") == GITHUB
            and os.environ.get("GITHUB_EVENT_NAME") == "push"
            and os.environ.get("GITHUB_REF") == f"refs/tags/v{VERSION}"
            and os.environ.get("GITHUB_SHA") == sha, "Expected the release tag workflow")
    require(channel in ("central", "npm"), "Expected central or npm")
    manifest = verify(CANDIDATE, sha, digest)
    require(any(name.startswith("central/") for name in manifest["sha256"]), "Missing Maven packages")
    require(tag_exists(CANDIDATE, sha), "Release tag missing")
    if preflight:
        npm_exists(CANDIDATE, sha)
        if not central_exists(CANDIDATE, sha):
            name = f"central-upload-v{VERSION}"
            count = subprocess.check_output(
                ["gh", "api", f"repos/{GITHUB}/actions/artifacts?name={name}", "--jq", ".total_count"],
                text=True).strip()
            require(count == "0", "Previous upload recorded. Check Central Portal before retrying")
            with open(os.environ["GITHUB_OUTPUT"], "a") as output:
                print(f"marker={name}", file=output)
        return
    if channel == "npm":
        require(central_exists(CANDIDATE, sha), "Maven Central must be public before npm")
    run_channel(channel, CANDIDATE, sha, "publish")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["candidate", "inspect", "verify", "publish", "notes",
                                        "preflight-tagged", "publish-tagged"])
    parser.add_argument("--commit", default="")
    parser.add_argument("--digest")
    parser.add_argument("--acceptance-digest")
    parser.add_argument("--channel", choices=["npm", "central", "tag"])
    parser.add_argument("--changelog", type=Path, default=ROOT / "CHANGELOG.md")
    args = parser.parse_args()
    if args.mode == "notes":
        print(notes(args.changelog.read_text(), VERSION))
        return
    os.chdir(ROOT)
    check_commit(args.commit)
    if args.mode == "candidate":
        print("Manifest SHA-256:", build(args.commit))
        return
    require(args.channel, "Specify one channel")
    if args.mode in ("preflight-tagged", "publish-tagged"):
        tagged_release(args.channel, args.commit, args.digest, preflight=args.mode == "preflight-tagged")
        return
    if args.mode == "publish":
        require(args.acceptance_digest, "Specify --acceptance-digest from P5")
        publish_snapshot(args)
        return
    verify(CANDIDATE, args.commit, args.digest)
    if args.channel == "central":
        require((CANDIDATE / "central").is_dir(), "Candidate does not include Android")
    print(args.commit, VERSION, args.digest, flush=True)
    run_channel(args.channel, CANDIDATE, args.commit, args.mode)


if __name__ == "__main__":
    main()
