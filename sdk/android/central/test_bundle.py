"""Exercise the javap scan without requiring a second Kotlin compiler."""
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from bundle import check_metadata


class BundleTest(unittest.TestCase):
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
