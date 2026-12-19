"""Prepare Debug-only inputs for the Swift compiler and ibtool."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from xml.parsers import expat


def mark_document(source, target, relative):
    data = source.read_bytes()
    parser = expat.ParserCreate()
    lines = {}

    def remember(_, attributes):
        if "id" in attributes:
            lines[attributes["id"]] = parser.CurrentLineNumber

    parser.StartElementHandler = remember
    parser.Parse(data, True)
    document = ET.fromstring(data)
    key = "mobileUseInterfaceBuilderSource"
    for element in list(document.iter()):
        identifier = element.get("id")
        if identifier is None or element.find("rect[@key='frame']") is None:
            continue
        attributes = element.find("userDefinedRuntimeAttributes")
        if attributes is None:
            attributes = ET.SubElement(element, "userDefinedRuntimeAttributes")
        if attributes.find(f"userDefinedRuntimeAttribute[@keyPath='{key}']") is not None:
            raise ValueError(f"{relative}: {identifier} already uses {key}")
        ET.SubElement(attributes, "userDefinedRuntimeAttribute", type="string", keyPath=key,
                      value=f"{lines[identifier]}:{identifier}:{relative}")
    ET.ElementTree(document).write(target, encoding="UTF-8", xml_declaration=True)


def prepare(root, output, sources):
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        stage = Path(temp)
        swift = []
        inputs = sorted({source.resolve(strict=True).relative_to(root) for source in sources})
        for relative in inputs:
            if "\\" in str(relative) or any(ord(c) < 32 for c in str(relative)):
                raise ValueError(f"Invalid source path: {relative!r}")
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            if relative.suffix == ".swift":
                swift.append(relative)
            elif relative.suffix in (".xib", ".storyboard"):
                mark_document(root / relative, target, relative)
            else:
                raise ValueError(f"Unsupported input: {relative}")
        if swift:
            tools = Path(__file__).resolve().parent
            env = dict(os.environ, SDKROOT=subprocess.check_output(
                ["xcrun", "--sdk", "macosx", "--show-sdk-path"], text=True).strip())
            subprocess.run(["xcrun", "swift", "run", "--package-path", tools,
                            "MarkViews", root, stage, *swift], env=env, check=True)
        # SwiftPM may reuse old objects when only the redirected input changes.
        digest = hashlib.sha256()
        for relative in inputs:
            digest.update(os.fsencode(root / relative) + b"\0")
            digest.update((stage / relative).read_bytes() + b"\0")
        destination = output / digest.hexdigest()
        overlay = {"version": 0, "use-external-names": False, "roots": [
            {"type": "file", "name": str(root / path), "external-contents": str(destination / path)}
            for path in swift
        ]}
        (stage / "overlay.json").write_text(json.dumps(overlay), encoding="utf-8")
        if not destination.exists():
            try:
                stage.rename(destination)
            except OSError:
                if not destination.is_dir():
                    raise
        return destination


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--root", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("inputs", type=Path, nargs="+")
    args = cli.parse_args()
    print(prepare(args.root.resolve(strict=True), args.output.resolve(), args.inputs))
