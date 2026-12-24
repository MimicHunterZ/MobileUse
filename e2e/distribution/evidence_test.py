import copy
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import accept
import evidence


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        self.sha = "a" * 40
        self.digest = "b" * 64
        self.manifest = dict(commit=self.sha, version=accept.release.VERSION,
                             sha256={accept.release.TARBALL: "c" * 64, "central/test": "d" * 64})
        self.record = evidence.header(self.manifest, self.digest)
        self.record["hosts"] = {
            name: dict(revision=self.sha, debugSha256="1" * 64, releaseSha256="2" * 64,
                       lockSha256="3" * 64, checks=dict.fromkeys(evidence.CHECKS, True))
            for name in evidence.HOSTS
        }

    def test_native_pods_is_required_separately_from_swiftpm(self):
        self.assertIn("ios", self.record["hosts"])
        self.assertIn("cocoapods-ios", self.record["hosts"])
        with self.assertRaisesRegex(ValueError, "does not match"):
            evidence.validate({**self.record, "schema": 1}, self.manifest, self.digest)
        del self.record["hosts"]["cocoapods-ios"]
        with self.assertRaisesRegex(ValueError, "Missing"):
            evidence.validate(self.record, self.manifest, self.digest)

    def test_mismatch(self):
        evidence.validate(self.record, self.manifest, self.digest)
        for key in ("commit", "tarballSha256", "manifestSha256", "version"):
            with self.subTest(key), self.assertRaises(ValueError):
                evidence.validate({**self.record, key: "bad"}, self.manifest, self.digest)
        for host in evidence.HOSTS:
            for key, value in (("revision", "b" * 40), ("releaseSha256", "1" * 64),
                               ("debugSha256", "stale"), ("lockSha256", None)):
                bad = copy.deepcopy(self.record)
                bad["hosts"][host][key] = value
                with self.subTest(host, key=key), self.assertRaises(ValueError):
                    evidence.validate(bad, self.manifest, self.digest)
            for check in evidence.CHECKS:
                bad = copy.deepcopy(self.record)
                del bad["hosts"][host]["checks"][check]
                with self.subTest(host, check=check), self.assertRaises(ValueError):
                    evidence.validate(bad, self.manifest, self.digest)

    def test_failed_or_skipped_host_cannot_publish(self):
        args = SimpleNamespace(commit=self.sha, digest=self.digest, android="test", ios="test", url="test")
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            output = root / "acceptance.json"
            for name in self.manifest["sha256"]:
                path = root / name
                path.parent.mkdir(exist_ok=True)
                path.write_text(name)
                self.manifest["sha256"][name] = evidence.digest_path(path)
            with patch.object(accept.release, "CANDIDATE", root), patch.object(accept.release, "check_commit"), \
                    patch.object(accept.release, "verify", return_value=self.manifest):
                def completed(host, *_):
                    return self.record["hosts"][host]

                accept.accept(args, output, completed)
                self.assertTrue(output.exists())
                self.record["hosts"]["ios"]["checks"]["tap"] = False
                with self.assertRaises(ValueError):
                    accept.accept(args, output, completed)
                self.assertFalse(output.exists())
                (root / "central/test").write_text("modified")
                with self.assertRaisesRegex(ValueError, "Changed candidate"):
                    accept.accept(args, output, completed)
                self.assertFalse(output.exists())

    def test_dirty_checkout_invalidates_previous_pass(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "acceptance.json"
            output.write_text("stale")
            args = SimpleNamespace(commit=self.sha)
            with patch.object(accept.release, "check_commit", side_effect=ValueError("dirty")):
                with self.assertRaisesRegex(ValueError, "dirty"):
                    accept.accept(args, output, None)
            self.assertFalse(output.exists())


if __name__ == "__main__":
    unittest.main()
