"""Offline release tests. Run with python3 -B scripts/release_test.py."""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import release as r


class ReleaseTest(unittest.TestCase):
    sha = "a" * 40

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.directory = self.root / "candidate"
        tgz = self.root / "artifacts/npm" / r.TARBALL
        tgz.parent.mkdir(parents=True)
        package = json.dumps({"name": r.PACKAGE, "version": r.VERSION}).encode()
        with tarfile.open(tgz, "w:gz") as archive:
            entry = tarfile.TarInfo("package/package.json")
            entry.size = len(package)
            archive.addfile(entry, io.BytesIO(package))
        self.digest = r.stage(self.directory, self.sha, tgz)
        self.data = tgz.read_bytes()

    def test_candidate_checks_staged_maven_files_once_before_writing_manifest(self):
        repo = self.root / "staging"
        candidate = self.root / "full"
        tarball = self.directory / r.TARBALL
        remote = {}
        for path in r.bundle.artifacts(repo):
            path.parent.mkdir(parents=True, exist_ok=True)
            data = path.name.encode()
            path.write_bytes(data)
            for algorithm in ("md5", "sha1", "sha256", "sha512"):
                Path(f"{path}.{algorithm}").write_text(hashlib.new(algorithm, data).hexdigest())
            remote[f"{r.CENTRAL}/{path.relative_to(repo)}"] = data
        with (
            patch.object(r.bundle, "check_repository") as check,
            patch.object(r, "read_public", side_effect=remote.__getitem__) as read,
        ):
            digest = r.stage(candidate, self.sha, tarball, repo)
            manifest = r.verify(candidate, self.sha, digest)
            self.assertEqual(len(manifest["sha256"]), 37)
            for _ in range(2):
                self.assertTrue(r.central_exists(candidate, self.sha))
            self.assertEqual(read.call_count, 2 * 36)
            check.assert_called_once_with(candidate / "central")

            rejected = self.root / "rejected"
            check.side_effect = ValueError("invalid Kotlin metadata")
            with self.assertRaisesRegex(ValueError, "invalid Kotlin metadata"):
                r.stage(rejected, self.sha, tarball, repo)
            self.assertFalse((rejected / "manifest.json").exists())

    def test_sdk_only_repository_cannot_pass_inventory(self):
        repo = self.directory / "central"
        repo.mkdir()
        with patch.object(r.bundle, "sdk_artifacts", return_value=[]):
            with self.assertRaisesRegex(FileNotFoundError, "mobileuse-xml-locate"):
                r.inventory(self.directory, self.sha)

    def test_candidate_rejects_replaced_flutter_aar_even_with_an_updated_checksum(self):
        bridge = self.directory / "central" / f"mobileuse-flutter-{r.VERSION}.aar"
        bridge.parent.mkdir()
        bridge.write_bytes(b"candidate")
        checksum = Path(f"{bridge}.sha256")
        checksum.write_text(r.sha256(bridge.read_bytes()))
        with patch.object(r.bundle, "artifacts", return_value=[bridge]):
            data = json.dumps(r.inventory(self.directory, self.sha)).encode()
            (self.directory / "manifest.json").write_bytes(data)
            bridge.write_bytes(b"unrelated build")
            with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                r.verify(self.directory, self.sha, r.sha256(data))
            checksum.write_text(r.sha256(bridge.read_bytes()))
            with self.assertRaisesRegex(ValueError, "Candidate mismatch"):
                r.verify(self.directory, self.sha, r.sha256(data))

    @patch.object(r.subprocess, "run")
    @patch.object(r.subprocess, "check_output")
    def test_commit_gate(self, output, run):
        output.side_effect = ["b" * 40, self.sha, b" M VERSION", self.sha, b""]
        for _ in range(2):
            with self.assertRaises(ValueError):
                r.check_commit(self.sha)
        r.check_commit(self.sha)
        run.assert_called_once_with(["node", "scripts/version.ts", "--check"], check=True)

    @patch.object(r, "publish_npm")
    @patch.object(r, "read_public")
    def test_no_downgrade_or_write_on_network_failure(self, read, publish):
        read.side_effect = [json.dumps({"versions": {}, "dist-tags": {"latest": "2.0.0"}}),
                            TimeoutError("unavailable")]
        with patch.object(r, "VERSION", "1.0.0"):
            for error in [ValueError, TimeoutError]:
                with self.assertRaises(error):
                    r.run_channel("npm", self.directory, self.sha, "publish")
        publish.assert_not_called()

    def test_manifest(self):
        r.verify(self.directory, self.sha, self.digest)
        for sha, digest in [(self.sha, "bad"), ("b" * 40, self.digest)]:
            with self.assertRaises(ValueError):
                r.verify(self.directory, sha, digest)
        with (self.directory / r.TARBALL).open("ab") as target:
            target.write(b"tamper")
        with self.assertRaises(ValueError):
            r.verify(self.directory, self.sha, self.digest)

    @patch.object(r, "check_commit")
    def test_publish_requires_p5(self, check):
        import accept

        with self.assertRaisesRegex(ValueError, "Missing local Maven"):
            r.accepted(self.directory, self.sha, self.digest, "unused")
        repo = self.directory / "central"
        repo.mkdir()
        (repo / "test.aar").write_bytes(b"android")
        (repo / "test.aar.sha256").write_text(r.sha256(b"android"))
        artifacts = patch.object(r.bundle, "artifacts", lambda path: [path / "test.aar"])
        artifacts.start()
        self.addCleanup(artifacts.stop)
        manifest = r.inventory(self.directory, self.sha)
        data = json.dumps(manifest).encode()
        (self.directory / "manifest.json").write_bytes(data)
        self.digest = r.sha256(data)
        hosts = {
            name: dict(revision=self.sha, checks=dict.fromkeys(r.evidence.CHECKS, True),
                       debugSha256="1" * 64, releaseSha256="2" * 64, lockSha256="3" * 64)
            for name in r.evidence.HOSTS
        }
        path = self.root / "distribution/acceptance.json"
        path.parent.mkdir()
        args = ["release.py", "publish", "--commit", self.sha, "--digest", self.digest, "--channel", "npm"]
        with patch.object(r, "CANDIDATE", self.directory), patch.object(r.sys, "argv", args):
            with self.assertRaisesRegex(ValueError, "acceptance-digest"):
                r.main()
            args.extend(["--acceptance-digest", "0" * 64])
            with self.assertRaisesRegex(ValueError, "Missing P5"):
                r.main()
            options = SimpleNamespace(commit=self.sha, digest=self.digest, android="serial", ios="udid", url="local")
            accept.accept(options, path, lambda name, *args: hosts[name])
            original = path.read_bytes()
            record = json.loads(original)
            args[-1] = r.sha256(original)
            with patch.dict(record["hosts"]["ios"], {"debugSha256": "e" * 64}):
                path.write_text(json.dumps(record))
                with self.assertRaisesRegex(ValueError, "Unapproved P5"):
                    r.main()
            for key in ["commit", "manifestSha256", "tarballSha256", "version"]:
                path.write_text(json.dumps({**record, key: "wrong"}))
                args[-1] = r.sha256(path.read_bytes())
                with self.assertRaises(ValueError):
                    r.main()
            for name in r.evidence.HOSTS:
                host = record["hosts"][name]
                for field, value in [("revision", "wrong"), ("lockSha256", ""),
                                     ("checks", {**host["checks"], "callback": False})]:
                    with patch.dict(host, {field: value}):
                        path.write_text(json.dumps(record))
                        args[-1] = r.sha256(path.read_bytes())
                        with self.assertRaises(ValueError):
                            r.main()
                with patch.dict(record, {"hosts": {k: v for k, v in record["hosts"].items() if k != name}}):
                    path.write_text(json.dumps(record))
                    args[-1] = r.sha256(path.read_bytes())
                    with self.assertRaises(ValueError):
                        r.main()
            args[-1] = r.sha256(original)
            path.write_bytes(original)

            def replace_original(directory, sha):
                for file in [path, self.directory / r.TARBALL, self.directory / "manifest.json", repo / "test.aar"]:
                    file.write_bytes(b"replaced")
                return False

            def send(directory, sha):
                self.assertNotEqual(directory, self.directory)
                self.assertEqual((directory / r.TARBALL).read_bytes(), self.data)
                self.assertEqual((directory / "central/test.aar").read_bytes(), b"android")
                r.accepted(directory, sha, self.digest, args[-1])

            with (
                patch.object(r, "npm_exists", side_effect=[False, True]),
                patch.object(r, "tag_exists", side_effect=replace_original),
                patch.object(r, "central_exists", return_value=True),
                patch.object(r, "publish_npm", side_effect=send) as publish,
                patch.object(r.time, "sleep"),
            ):
                r.main()
                publish.assert_called_once()
                self.assertFalse(publish.call_args.args[0].exists())

    def test_tagged_release_gates(self):
        output = self.root / "output"
        env = dict(GITHUB_REPOSITORY=r.GITHUB, GITHUB_EVENT_NAME="push",
                   GITHUB_REF=f"refs/tags/v{r.VERSION}", GITHUB_SHA=self.sha, GITHUB_OUTPUT=str(output))
        args = ["release.py", "preflight-tagged", "--channel", "central",
                "--commit", self.sha, "--digest", self.digest]
        with (
            patch.dict(os.environ, env), patch.object(r.sys, "argv", args),
            patch.object(r, "check_commit"),
            patch.object(r, "verify", return_value={"sha256": {"central/sdk": "digest"}}),
            patch.object(r, "tag_exists", return_value=True) as tag,
            patch.object(r, "central_exists", return_value=False) as central,
            patch.object(r, "npm_exists", return_value=False),
            patch.object(r.subprocess, "check_output", return_value="1") as records,
            patch.object(r, "run_channel") as publish,
        ):
            for name in env.keys() - {"GITHUB_OUTPUT"}:
                with patch.dict(os.environ, {name: "wrong"}), self.assertRaisesRegex(ValueError, "workflow"):
                    r.main()
            tag.return_value = False
            with self.assertRaisesRegex(ValueError, "tag missing"):
                r.main()
            tag.return_value = True
            with self.assertRaisesRegex(ValueError, "Previous upload"):
                r.main()
            self.assertFalse(output.exists())
            records.return_value = "0"
            r.main()
            self.assertEqual(output.read_text(), f"marker=central-upload-v{r.VERSION}\n")
            args[1] = "publish-tagged"
            args[3] = "npm"
            with self.assertRaisesRegex(ValueError, "Central must be public"):
                r.main()
            publish.assert_not_called()
            args[3] = "central"
            r.main()
            publish.assert_called_once_with("central", r.CANDIDATE, self.sha, "publish")
            central.return_value = True
            args[3] = "npm"
            r.main()
            publish.assert_called_with("npm", r.CANDIDATE, self.sha, "publish")

    def test_versions(self):
        for version, tag in [("1.0.0", "latest"), ("0.1.0-beta.2", "beta"), ("0.1.0-rc.0", "rc")]:
            self.assertEqual(r.dist_tag(version), tag)
            with patch.object(r, "VERSION", version), patch.object(r.subprocess, "run") as run:
                r.publish_npm(self.directory, self.sha)
                self.assertEqual(run.call_args.args[0][-2:], ["--tag", tag])
                self.assertIn("--@mimichunterz:registry=https://registry.npmjs.org", run.call_args.args[0])
        for version in ["0.1.0-beta.01", "1.0.0-alpha.0", "1.1", "01.0.0"]:
            with self.assertRaises(ValueError):
                r.dist_tag(version)

    def test_notes(self):
        section = "## [0.1.0] - 2026-01-01\n### Added\n- text\n"
        source = "# Changes\n## Unreleased\nnext\n" + section + "## 0.0.1\nold"
        self.assertEqual(r.notes(source, "0.1.0"), "### Added\n- text")
        for invalid in [section * 2, "## 0.1.0-beta.0\nbeta", "## 0.1.0\n"]:
            with self.assertRaises(ValueError):
                r.notes(invalid, "0.1.0")

    @patch.object(r, "publish_npm")
    @patch.object(r, "read_public")
    @patch.object(r, "tag_exists", return_value=False)
    @patch.object(r, "central_exists", return_value=True)
    def test_retry(self, central, tag, read, publish):
        integrity = "sha512-" + base64.b64encode(hashlib.sha512(self.data).digest()).decode()
        url = f"{r.REGISTRY}/{r.PACKAGE}/-/mobileuse-{r.VERSION}.tgz"
        package = {"name": r.PACKAGE, "version": r.VERSION, "dist": {"integrity": integrity, "tarball": url}}
        metadata = json.dumps({"versions": {r.VERSION: package}, "dist-tags": {r.dist_tag(r.VERSION): r.VERSION}}).encode()
        read.side_effect = [None, metadata, self.data, metadata, self.data, metadata, b"other"]
        with patch.object(r.time, "sleep"):
            r.run_channel("npm", self.directory, self.sha, "publish")
            r.run_channel("npm", self.directory, self.sha, "publish")
            with self.assertRaises(ValueError):
                r.run_channel("npm", self.directory, self.sha, "publish")
        publish.assert_called_once()
        tag.assert_called_once()
        self.assertEqual(read.call_args.args, (url,))
        read.side_effect = [metadata.replace(b"registry.npmjs.org", b"registry.npmjs.org.evil.invalid")]
        with self.assertRaisesRegex(ValueError, "Untrusted"):
            r.npm_exists(self.directory, self.sha)

    def test_npm_processing_can_outlast_the_first_minute(self):
        with (
            patch.object(r, "npm_exists", side_effect=[False] * 15 + [True]),
            patch.object(r, "central_exists", return_value=True),
            patch.object(r, "tag_exists", return_value=True),
            patch.object(r, "publish_npm") as publish,
            patch.object(r.time, "sleep"),
        ):
            r.run_channel("npm", self.directory, self.sha, "publish")
            publish.assert_called_once_with(self.directory, self.sha)

    def test_joint_preflight(self):
        from itertools import permutations
        for channel, other, third in permutations(["npm", "tag", "central"]):
            for error in [ValueError("conflict"), TimeoutError("service unavailable")]:
                with (
                    patch.object(r, channel + "_exists", return_value=False),
                    patch.object(r, other + "_exists", side_effect=error),
                    patch.object(r, third + "_exists", return_value=True),
                    patch.object(r, "publish_" + channel) as publish,
                ):
                    with self.assertRaises(type(error)):
                        r.run_channel(channel, self.directory, self.sha, "publish")
                    publish.assert_not_called()

    @patch.object(r.time, "sleep")
    def test_staged_retry(self, sleep):
        from contextlib import ExitStack
        writes = []
        marker = self.root / r.VERSION
        with ExitStack() as stack:
            stack.enter_context(patch.dict(os.environ, {"CENTRAL_STATE_DIR": str(self.root)}))
            for channel in ["npm", "tag", "central"]:
                stack.enter_context(patch.object(r, channel + "_exists",
                                                 lambda *args, name=channel: name in writes))
                stack.enter_context(patch.object(r, "publish_" + channel,
                                                 lambda *args, name=channel: writes.append(name)))
            marker.write_text("pending")
            with self.assertRaisesRegex(ValueError, "Previous upload"):
                r.run_channel("npm", self.directory, self.sha, "publish")
            self.assertEqual(writes, [])
            marker.unlink()
            for name in ["npm", "npm", "central", "central", "tag", "tag"]:
                if "central" in writes:
                    marker.write_text("already public")
                r.run_channel(name, self.directory, self.sha, "publish")
            self.assertEqual(writes, ["npm", "central", "tag"])

    @patch.object(r, "urlopen", side_effect=TimeoutError)
    def test_lost_upload_response(self, upload):
        with self.assertRaises(TimeoutError):
            r.upload_once(None, self.sha, self.root)
        with self.assertRaises(FileExistsError):
            r.upload_once(None, self.sha, self.root)
        upload.assert_called_once()


    @patch.object(r, "urlopen")
    def test_upload_receipt(self, upload):
        upload.return_value.__enter__.return_value.read.return_value = b"deployment-id"
        r.upload_once(None, self.sha, self.root)
        self.assertEqual((self.root / r.VERSION).read_text().splitlines(),
                         [f"{self.sha} upload started", "deployment-id"])
        with self.assertRaises(FileExistsError):
            r.upload_once(None, "b" * 40, self.root)
        upload.assert_called_once()

    @patch.object(r, "publish_central")
    @patch.object(r, "read_public")
    def test_central(self, read, publish):
        repo = self.directory / "central"
        repo.mkdir()
        paths = [repo / "one", repo / "two"]
        for path in paths:
            path.write_bytes(b"ok")
        with patch.object(r.bundle, "artifacts", return_value=paths):
            read.side_effect = [b"ok", b"ok", b"ok", None, b"wrong"]
            r.run_channel("central", self.directory, self.sha, "publish")
            for _ in range(2):
                with self.assertRaises(ValueError):
                    r.run_channel("central", self.directory, self.sha, "publish")
        publish.assert_not_called()

    @patch.object(r.time, "sleep")
    @patch.object(r, "publish_central")
    @patch.object(r, "read_public")
    @patch.object(r, "npm_exists", return_value=False)
    @patch.object(r, "tag_exists", return_value=False)
    def test_central_first_publication(self, tag, npm, read, publish, sleep):
        repo = self.directory / "central"
        paths = [repo / "io/github/mimichunterz" / name for name in ("sdk.aar", "sdk.pom")]
        paths[0].parent.mkdir(parents=True)
        for path in paths:
            path.write_bytes(b"ok")
        with patch.object(r.bundle, "artifacts", return_value=paths), patch.dict(
            os.environ, {"CENTRAL_STATE_DIR": str(self.root)}
        ):
            read.side_effect = [None, None, None, None, b"ok", None, b"ok", b"ok", b"ok", b"ok"]
            r.run_channel("central", self.directory, self.sha, "inspect")
            publish.assert_not_called()
            r.run_channel("central", self.directory, self.sha, "publish")
            publish.assert_called_once()
            self.assertEqual(sleep.call_count, 2)
            r.run_channel("central", self.directory, self.sha, "verify")
            self.assertEqual(read.call_args.args[0], f"{r.CENTRAL}/io/github/mimichunterz/sdk.pom")
            (self.root / r.VERSION).write_text("upload started")
            read.side_effect = [None, None]
            with self.assertRaisesRegex(ValueError, "Previous upload"):
                r.run_channel("central", self.directory, self.sha, "inspect")

    @patch.object(r, "publish_tag")
    @patch.object(r.subprocess, "check_output")
    def test_tag(self, command, publish):
        ref = f"refs/tags/v{r.VERSION}"
        command.return_value = ""
        r.run_channel("tag", self.directory, self.sha, "inspect")
        with self.assertRaises(ValueError):
            r.run_channel("tag", self.directory, self.sha, "verify")
        command.return_value = f"other\t{ref}\n{self.sha}\t{ref}^{{}}"
        r.run_channel("tag", self.directory, self.sha, "publish")
        command.return_value = f"other\t{ref}"
        with self.assertRaises(ValueError):
            r.run_channel("tag", self.directory, self.sha, "publish")
        publish.assert_not_called()


if __name__ == "__main__":
    unittest.main()
