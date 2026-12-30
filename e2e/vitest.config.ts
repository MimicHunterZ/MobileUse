import assert from "node:assert/strict";
import { basename } from "node:path";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

class OriginalOrder extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const suites = ["swiftui-tap", "mixed", "catalog", "session", "lifecycle", "swipe"];
    const name = (file: TestSpecification) => basename(file.moduleId, ".e2e.ts");
    assert.deepEqual(files.map(name).sort(), suites.toSorted());
    return files.toSorted((a, b) => suites.indexOf(name(a)) - suites.indexOf(name(b)));
  }
}

export default defineConfig({
  test: {
    include: ["e2e/*/*.e2e.ts"],
    tags: [{ name: "android-kotlin" }],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    sequence: { concurrent: false, sequencer: OriginalOrder },
  },
});
