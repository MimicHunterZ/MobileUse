import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { stringifyJson, stringifyJsonIterative } from "@mimichunterz/mobileuse-protocol";
import { checkSnapshotView } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";

export type ReviewSample = {
  key: string;
  full: Parameters<typeof checkSnapshotView>[2];
  yaml: string;
  png: string;
  filename?: string;
  text?: string;
};
type Report = {
  cases: { id: string; states: ReviewSample[] }[];
  [field: string]: unknown;
};

export async function writeReview(output: string, report: Report) {
  const { serializeTreeText, serializeTreeYaml } = await import("@mimichunterz/mobileuse-daemon");
  const keys = new Set();
  assert(report.cases.length > 0, "Empty report");
  for (const item of report.cases) {
    assert.equal(item.states[0]?.key, item.id);
    for (const state of item.states) {
      const { key, yaml, full, png } = state;
      assert(!keys.has(key), `Duplicate state: ${key}`);
      keys.add(key);
      const view = parse(yaml);
      checkSnapshotView(view, [], full);
      const { snapshotPath } = view;
      const image = Buffer.from(png, "base64");
      assert.equal(image.readUInt32BE(16), full.screen.width, key);
      assert.equal(image.readUInt32BE(20), full.screen.height, key);
      state.filename = basename(snapshotPath);
      const { snapshotId, screen, tree: roots, pages, truncated } = full;
      assert.equal(screen.unit, "px");
      const raw = {
        screen: { ...screen, unit: "px" as const },
        roots,
        ...(pages && { pages }),
        ...(truncated !== undefined && { truncated }),
      };
      const options = { snapshotPath: state.filename };
      state.text = serializeTreeText(snapshotId, raw, options);
      state.yaml = serializeTreeYaml(snapshotId, raw, options);
    }
  }
  const template = readFileSync(join(import.meta.dirname, "review.template.html"), "utf8");
  const payload = stringifyJson(report, false).replaceAll("<", "\\u003c");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(
    output,
    template
      .replace('"__JSON_WRITER__"', () => stringifyJsonIterative.toString())
      .replace('"__SAMPLES__"', () => payload),
  );
  console.log(`Wrote ${output} (${report.cases.length} cases, ${keys.size} snapshots)`);
}
