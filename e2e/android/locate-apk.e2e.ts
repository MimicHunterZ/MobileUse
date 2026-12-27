import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { apk, buildLocate, locateDirectory } from "./build-locate.ts";

const KEY = "mobileuse_locate_xml_source";
const MARKER = "MOBILEUSE_XML_2|";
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

function compareDebug(aapt: string, baseline: string, tagged: string, mode: "marked" | "reserved") {
  const before = resources(aapt, baseline);
  const after = resources(aapt, tagged);

  assert.deepEqual(new Set(after.values()), new Set([...before.values(), `id/${KEY}`]));
  assert.equal(new Set(before.values()).has(`id/${KEY}`), mode === "reserved");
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
  return marks;
}

describe("Android XML locate", () => {
  let aapt: string;
  beforeAll(() => {
    aapt = buildLocate();
  });
  const layout = (kind: string, path: string) => dump(aapt, "xmltree", apk(kind), path);

  it("preserves Debug layouts, Jetifier classes and the Manifest and leaves Release unmarked", () => {
    const marks = compareDebug(aapt, apk("baseline"), apk("tagged"), "marked");
    const legacy = "res/layout/legacy.xml";
    expect(layout("baseline", legacy)).toContain("E: androidx.core.widget.NestedScrollView");
    expect(layout("tagged", legacy)).toContain(`${MARKER}aar|${legacy}|`);
    const release = apk("release");
    const releaseIds = resources(aapt, release);
    expect([...releaseIds.values()]).not.toContain(`id/${KEY}`);
    for (const name of layouts(release)) expect(layout("release", name)).not.toContain(MARKER);
    writeFileSync(
      join(locateDirectory(), "apk-equivalence.json"),
      JSON.stringify({
        manifestEquivalent: true,
        layouts: marks,
        releaseUnmarked: true,
      }),
    );
  });

  it("marks the selected app, landscape and generated layouts and avoids uncertain sources", () => {
    for (const [file, text, source] of [
      ["layout/owned", "App winner", "src/main/res/layout/owned.xml"],
      ["layout-land/owned", "Landscape winner", "src/main/res/layout-land/owned.xml"],
      [
        "layout/generated",
        "Generated winner",
        "build/generated/res/generateFixtureLayout/layout/generated.xml",
      ],
    ] as const) {
      const path = `res/${file}.xml`;
      const xml = layout("tagged", path);
      expect(xml).toContain(text);
      const encoded = xml.split(`${MARKER}project|${path}|`)[1]?.split("|")[1];
      assert(encoded, `Missing project marker: ${path}`);
      expect(Buffer.from(encoded, "base64url").toString()).toBe(source);
    }
    for (const file of ["layout/ambiguous", "layout-night-v8/owned"]) {
      expect(layout("tagged", `res/${file}.xml`)).not.toContain(MARKER);
    }
  });

  it("removes obsolete resources after renaming and deleting a large layout without clean", () => {
    for (const [kind, name] of [
      ["before", "before_rename"],
      ["renamed", "after_rename"],
    ] as const) {
      const path = `res/layout/${name}.xml`;
      expect(layout(kind, path)).toContain(`${MARKER}project|${path}|`);
    }
    expect([...resources(aapt, apk("renamed")).values()]).not.toContain("layout/before_rename");
    const deleted = [...resources(aapt, apk("tagged")).values()];
    for (const name of ["before_rename", "after_rename"])
      expect(deleted).not.toContain(`layout/${name}`);
  });

  it("leaves the entire Debug variant unchanged when the app declares the reserved ID", () => {
    const marks = compareDebug(aapt, apk("reserved-baseline"), apk("reserved"), "reserved");
    expect(new Set(Object.values(marks))).toEqual(new Set([0]));
  });
});
