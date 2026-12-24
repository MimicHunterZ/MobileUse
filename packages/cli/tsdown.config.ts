import { defineConfig } from "tsdown";

const bundled = [/^@mimichunterz\//, "es-module-lexer", "yaml", "@sinclair/typebox"];

export default defineConfig({
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
    worker: "src/code-mode/worker.ts",
    "daemon-bin": "../mused/dist/daemon-bin.mjs",
    "adb-watch": "../mused/dist/adb-watch.mjs",
  },
  format: ["esm"],
  deps: {
    alwaysBundle: bundled,
    onlyBundle: bundled,
    dts: { alwaysBundle: [/^@mimichunterz\//] },
  },
  dts: true,
  clean: true,
  sourcemap: false,
  copy: ["../mused/dist/muse-*", { from: "../../.agents/skills/mobileuse", to: "dist/skills" }],
});
