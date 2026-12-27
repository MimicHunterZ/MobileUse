"""Check AndroidJUnitRunner results before accepting a hosted emulator run."""
import json
from pathlib import Path
from xml.etree import ElementTree


def results(module):
    directory = Path(module, "build/outputs/androidTest-results/connected/debug")
    tests = []
    for path in directory.glob("TEST-*.xml"):
        for test in ElementTree.parse(path).iter("testcase"):
            if any(test.find(status) is not None for status in ("error", "failure", "skipped")):
                raise ValueError(f"Expected a passing test: {test.attrib}")
            tests.append((test.attrib["classname"].split(".")[-1], test.attrib["name"]))
    if not tests or len(tests) != len(set(tests)):
        raise ValueError(f"Missing or duplicate tests: {directory}")
    return tests


demo = results("demos/android")
sdk = results("sdk/android/mobileuse-sdk")
scenes = json.loads(Path("demos/android/scenarios.json").read_text(encoding="utf-8"))
expected = sorted(item["id"] for item in scenes if item["report"])
actual = sorted(name.rsplit("[", 1)[-1].removesuffix("]") for cls, name in demo if cls == "CatalogSnapshotTest")
if actual != expected:
    raise ValueError(f"Expected {expected}, got {actual}")
if not any(cls == "ComposeHandleTest" for cls, _ in demo) or not any(cls == "A11yActionsTest" for cls, _ in sdk):
    raise ValueError("Missing Compose handle or accessibility tests")
print(f"Verified {len(demo) + len(sdk)} instrumentation tests including {len(actual)} catalog scenes")
