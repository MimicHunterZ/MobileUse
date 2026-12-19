import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const KEY = "mobileuse_locate_xml_source";
const MARKER = "MUSE_XML_2|";
const LAYOUT = /^res\/layout(?:-[^/]+)?\/[^/]+\.xml$/;

function dump(aapt: string, kind: string, apk: string, file?: string): string {
  return execFileSync(aapt, ["dump", kind, ...(file ? ["--file", file] : []), apk], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
}

function resources(aapt: string, apk: string) {
  return new Map(
    [...dump(aapt, "resources", apk).matchAll(/^\s*resource (0x[0-9a-f]+) (\S+)/gm)].map(
      ([, id, name]) => [id as string, name as string],
    ),
  );
}

function layouts(apk: string): string[] {
  return execFileSync("unzip", ["-Z1", apk], { encoding: "utf8" })
    .split("\n")
    .filter((name) => LAYOUT.test(name))
    .sort();
}

function tree(aapt: string, apk: string, file: string, ids: Map<string, string>) {
  return dump(aapt, "xmltree", apk, file)
    .trimEnd()
    .split("\n")
    .map((line) =>
      line
        .replace(/ \(line=\d+\)$/, "")
        .replace(/([@(\x3f])0x[0-9a-fA-F]{8}/g, (literal, prefix: string) => {
          const name = ids.get(literal.slice(1));
          return name ? `${prefix}${name}` : literal;
        })
        .trimEnd(),
    );
}

function withoutMarks(lines: string[], file: string) {
  let count = 0;
  const output: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trimStart() === "E: tag") {
      const indentation = line.length - line.trimStart().length;
      let end = i + 1;
      while (end < lines.length) {
        const next = lines[end] as string;
        if (next.length - next.trimStart().length <= indentation) break;
        end++;
      }
      const attrs = lines.slice(i + 1, end);
      if (
        attrs.some((attr) => attr.includes(`@id/${KEY}`)) &&
        attrs.some((attr) => attr.includes(MARKER))
      ) {
        assert.equal(attrs.length, 2, `Unexpected source tag structure in ${file}`);
        i = end - 1;
        count++;
        continue;
      }
    }
    output.push(line);
  }
  return { output, count };
}

export function checkPackagedXml(aapt: string, baseline: string, tagged: string, release: string) {
  const before = resources(aapt, baseline);
  const after = resources(aapt, tagged);
  const releaseIds = resources(aapt, release);
  assert.deepEqual(new Set(after.values()), new Set([...before.values(), `id/${KEY}`]));
  assert(!new Set(before.values()).has(`id/${KEY}`));
  assert(!new Set(releaseIds.values()).has(`id/${KEY}`));
  assert.deepEqual(
    tree(aapt, baseline, "AndroidManifest.xml", before),
    tree(aapt, tagged, "AndroidManifest.xml", after),
  );
  const names = layouts(baseline);
  assert.deepEqual(names, layouts(tagged));
  const marks = Object.fromEntries(
    names.map((name) => {
      const original = tree(aapt, baseline, name, before);
      const translated = withoutMarks(tree(aapt, tagged, name, after), name);
      assert.deepEqual(translated.output, original, `APK layout changed: ${name}`);
      return [name, translated.count];
    }),
  );
  assert(
    Object.values(marks).some((count) => count > 0),
    "Tagged XML missing from Debug APK",
  );
  for (const name of layouts(release))
    assert(!tree(aapt, release, name, releaseIds).some((line) => line.includes(MARKER)));
  return { manifestEquivalent: true, layouts: marks, releaseUnmarked: true };
}
