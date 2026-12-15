import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parse } from "yaml";
import { checkSnapshotView } from "./snapshot.ts";

export function writeReview(output, report) {
  const keys = new Set();
  assert(report.cases.length > 0, "Empty report");
  for (const item of report.cases) {
    assert.equal(item.states[0].key, item.id);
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
      state.yaml = yaml.replace(/^snapshotPath: .*$/m, `snapshotPath: ${state.filename}`);
    }
  }
  const template = readFileSync(join(import.meta.dirname, "review.template.html"), "utf8");
  const payload = JSON.stringify(report).replaceAll("<", "\\u003c");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(
    output,
    template.replace('"__SAMPLES__"', () => payload),
  );
  console.log(`Wrote ${output} (${report.cases.length} cases, ${keys.size} snapshots)`);
}
