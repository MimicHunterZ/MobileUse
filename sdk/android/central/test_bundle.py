"""Check the SDK inventory and malformed archives without a second Kotlin compiler."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from bundle import DEPS, check_flutter, check_metadata


class BundleTest(unittest.TestCase):
    def test_bridge_is_published_with_only_a_direct_core_dependency(self):
        self.assertEqual(set(DEPS), {"sdk", "core", "protocol", "transport", "compose", "flutter"})
        self.assertEqual(DEPS["flutter"], {"core": "compile"})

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
                        check_flutter(aar, jar)
            check_flutter(aar, jar)
            with ZipFile(jar, "a") as classes:
                classes.writestr("io/flutter/embedding/engine/FlutterEngine.class", b"engine")
            with self.assertRaisesRegex(ValueError, "bundled Flutter embedding"):
                check_flutter(aar, jar)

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
                check_metadata(jar)


if __name__ == "__main__":
    unittest.main()
