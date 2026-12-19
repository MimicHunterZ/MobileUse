"""Compare effective signed APK layouts and manifest, ignoring only provenance tags and line numbers."""
import argparse
import json
import re
import subprocess
from pathlib import Path
from zipfile import ZipFile

KEY = "mobileuse_locate_xml_source"
MARKER = "MUSE_XML_1|"
LAYOUT = re.compile(r"res/layout(?:-[^/]+)?/[^/]+\.xml\Z")
RESOURCE = re.compile(r"^\s*resource (0x[0-9a-f]+) (\S+)")
LINE = re.compile(r" \(line=\d+\)$")
NUMERIC_ID = re.compile(r"0x[0-9a-fA-F]{8}")


def dump(aapt, kind, apk, file=None):
    extras = ["--file", file] if file else []
    return subprocess.check_output([aapt, "dump", kind, *extras, str(apk)], text=True)


def read_apk(aapt, apk):
    resources = dump(aapt, "resources", apk).splitlines()
    table = {m[1]: m[2] for line in resources if (m := RESOURCE.search(line))}
    with ZipFile(apk) as archive:
        layouts = {name for name in archive.namelist() if LAYOUT.fullmatch(name)}
    return table, resources, layouts


def normalize(line, table):
    return NUMERIC_ID.sub(lambda m: table.get(m[0], m[0]), LINE.sub("", line)).rstrip()


def manifest(aapt, apk, table):
    return [normalize(line, table) for line in dump(aapt, "xmltree", apk, "AndroidManifest.xml").splitlines()]


def layout(aapt, apk, file, table):
    lines = dump(aapt, "xmltree", apk, file).splitlines()
    result, marks = [], 0
    pos = 0
    while pos < len(lines):
        line = lines[pos]
        if re.search(r"E: tag \(line=\d+\)$", line):
            depth = len(line) - len(line.lstrip())
            end = pos + 1
            while end < len(lines) and len(lines[end]) - len(lines[end].lstrip()) > depth:
                end += 1
            body = lines[pos + 1 : end]
            has_key = any(f"@id/{KEY}" in normalize(item, table) for item in body)
            if has_key and any(MARKER in item for item in body):
                assert len(body) == 2, (file, body)
                pos = end
                marks += 1
                continue
        result.append(normalize(line, table))
        pos += 1
    return result, marks


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--aapt2", required=True)
    cli.add_argument("baseline", type=Path)
    cli.add_argument("tagged", type=Path)
    cli.add_argument("--expect-none", action="store_true")
    opts = cli.parse_args()

    before, _, left = read_apk(opts.aapt2, opts.baseline)
    after, _, right = read_apk(opts.aapt2, opts.tagged)
    if opts.expect_none:
        assert set(before.values()) == set(after.values())
    else:
        assert set(after.values()) - set(before.values()) == {f"id/{KEY}"}
        assert set(before.values()) <= set(after.values())
    assert left == right, (left - right, right - left)
    assert manifest(opts.aapt2, opts.baseline, before) == manifest(opts.aapt2, opts.tagged, after)
    marked = {}
    for file in sorted(left):
        original, raw_count = layout(opts.aapt2, opts.baseline, file, before)
        edited, tagged_count = layout(opts.aapt2, opts.tagged, file, after)
        assert raw_count == 0
        assert original == edited, (file, original, edited)
        if tagged_count:
            marked[file] = tagged_count
    assert bool(marked) != opts.expect_none, marked
    print(json.dumps({"manifestEquivalent": True, "layoutCount": len(left), "markCounts": marked}, indent=2))


if __name__ == "__main__":
    main()
