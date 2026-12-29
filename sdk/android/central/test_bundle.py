"""Check the SDK inventory and malformed archives without a second Kotlin compiler."""
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import bundle


class BundleTest(unittest.TestCase):
    def test_inventory_does_not_depend_on_repository_contents(self):
        with TemporaryDirectory() as tmp:
            paths = list(bundle.artifacts(Path(tmp)))
        self.assertEqual(len(paths), 36)
        self.assertEqual(len(set(paths)), 36)
        self.assertEqual(sum(path.suffix == ".aar" for path in paths), 5)
        self.assertEqual(sum(path.suffix == ".pom" for path in paths), 8)
        self.assertIn(f"{bundle.xml_locate.PLUGIN}.gradle.plugin-{bundle.VERSION}.pom",
                      [path.name for path in paths])

    def test_standalone_bundle_rejects_invalid_repository_before_signing(self):
        with TemporaryDirectory() as tmp:
            target = Path(tmp) / "bundle.zip"
            with (
                patch.object(sys, "argv", ["bundle.py", tmp, str(target), "--key", "key"]),
                patch.object(bundle, "check_repository", side_effect=ValueError("invalid SDK")) as check,
                patch.object(subprocess, "run") as sign,
                self.assertRaisesRegex(ValueError, "invalid SDK"),
            ):
                bundle.main()
            check.assert_called_once_with(Path(tmp))
            sign.assert_not_called()
            self.assertFalse(target.exists())

    def test_bridge_is_published_with_only_a_direct_core_dependency(self):
        self.assertEqual(set(bundle.DEPS), {"sdk", "core", "protocol", "transport", "compose", "flutter"})
        self.assertEqual(bundle.DEPS["flutter"], {"core": "compile"})

    def test_flutter_must_export_both_services_without_bundling_the_engine(self):
        with TemporaryDirectory() as tmp, ZipFile(Path(tmp) / "bridge.aar", "w") as aar:
            jar = Path(tmp) / "classes.jar"
            package = "io.github.mimichunterz.mobileuse"
            for service, provider in [("NodeProvider", "FlutterProvider"), ("FlutterEvalService", "AndroidFlutterEvalService")]:
                with ZipFile(jar, "a") as classes:
                    name = f"{package}.flutter.{provider}"
                    classes.writestr(f"META-INF/services/{package}.core.{service}", name)
                    classes.writestr(name.replace(".", "/") + ".class", b"provider")
                if service == "NodeProvider":
                    with self.assertRaisesRegex(ValueError, "FlutterEvalService"):
                        bundle.check_flutter(aar, jar)
            bundle.check_flutter(aar, jar)
            with ZipFile(jar, "a") as classes:
                classes.writestr("io/flutter/embedding/engine/FlutterEngine.class", b"engine")
            with self.assertRaisesRegex(ValueError, "bundled Flutter embedding"):
                bundle.check_flutter(aar, jar)

    def test_mixed_nested_metadata(self):
        with TemporaryDirectory() as tmp:
            source = Path(tmp) / "Outer.java"
            source.write_text("""
package kotlin;
@interface Metadata { int[] mv(); }
@Metadata(mv = {2, 0, 0})
class Outer {
    @Metadata(mv = {2, 1, 0}) public static class Nested {}
}
""")
            subprocess.run(["javac", "-d", tmp, source], check=True)
            jar = Path(tmp) / "mixed.jar"
            with ZipFile(jar, "w") as archive:
                for name in ("kotlin/Outer.class", "kotlin/Outer$Nested.class"):
                    archive.write(Path(tmp) / name, name)
            with self.assertRaisesRegex(ValueError, r"Outer\$Nested.*mv=\[2,1,0\]"):
                bundle.check_metadata(jar)


if __name__ == "__main__":
    unittest.main()
