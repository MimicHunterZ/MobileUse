"""Offline tests for Interface Builder markers and the compiler overlay."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

import prepare


class PrepareTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.output = self.root / "out"

    def test_marks_only_views_with_original_lines_without_changing_sources(self):
        source = self.root / "页面 A.storyboard"
        original = """<document>
<scene id="scene">
  <view id="root">
    <rect key="frame"/>
    <label id="label"><rect key="frame"/></label>
    <userDefinedRuntimeAttributes>
      <userDefinedRuntimeAttribute keyPath="original" value="kept"/>
    </userDefinedRuntimeAttributes>
  </view>
</scene>
</document>"""
        source.write_text(original, encoding="utf-8")
        first = prepare.prepare(self.root, self.output, [source, source])
        self.assertEqual(first, prepare.prepare(self.root, self.output, [source]))
        self.assertEqual(original, source.read_text(encoding="utf-8"))
        document = ET.parse(first / source.name)
        markers = document.findall(".//userDefinedRuntimeAttribute")
        self.assertCountEqual(
            [m.get("value") for m in markers],
            ["kept", "3:root:页面 A.storyboard", "5:label:页面 A.storyboard"],
        )
        self.assertEqual(2, sum(m.get("keyPath") == "mobileUseInterfaceBuilderSource" for m in markers))
        source.write_text("\n" + original, encoding="utf-8")
        second = prepare.prepare(self.root, self.output, [source])
        self.assertNotEqual(first, second)
        self.assertIn("4:root:", (second / source.name).read_text(encoding="utf-8"))
        self.assertIn("3:root:", (first / source.name).read_text(encoding="utf-8"))

    def test_rejects_conflicts_and_invalid_inputs_before_publishing(self):
        source = self.root / "View.xib"
        source.write_text(
            '<view id="x"><rect key="frame"/><userDefinedRuntimeAttributes>'
            '<userDefinedRuntimeAttribute keyPath="mobileUseInterfaceBuilderSource"/>'
            '</userDefinedRuntimeAttributes></view>', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "View.xib: x already uses"):
            prepare.prepare(self.root, self.output, [source])
        for name in ["Unsupported.h", "bad\nname.swift"]:
            invalid = self.root / name
            invalid.touch()
            with self.assertRaises(ValueError):
                prepare.prepare(self.root, self.output, [invalid])
        self.assertEqual([], list(self.output.iterdir()))

    @patch.object(prepare.subprocess, "check_output", return_value="/sdk\n")
    def test_overlay_points_to_staged_swift_files_and_keeps_original_names(self, sdk):
        source = self.root / "Views" / "Form.swift"
        source.parent.mkdir()
        source.write_text("original", encoding="utf-8")
        xib = self.root / "Form.xib"
        xib.write_text("<document/>", encoding="utf-8")

        def mark(args, *, env, check):
            self.assertTrue(check)
            self.assertEqual("/sdk", env["SDKROOT"])
            root, stage, relative = args[-3:]
            self.assertEqual(source, root / relative)
            (stage / relative).write_text("marked", encoding="utf-8")

        with patch.object(prepare.subprocess, "run", side_effect=mark) as compiler:
            result = prepare.prepare(self.root, self.output, [source, xib])
        compiler.assert_called_once()
        sdk.assert_called_once()
        target = result / "Views" / "Form.swift"
        self.assertEqual("original", source.read_text(encoding="utf-8"))
        self.assertEqual("marked", target.read_text(encoding="utf-8"))
        self.assertEqual(json.loads((result / "overlay.json").read_text(encoding="utf-8")), {
            "version": 0, "use-external-names": False,
            "roots": [{"type": "file", "name": str(source), "external-contents": str(target)}],
        })


if __name__ == "__main__":
    unittest.main()
