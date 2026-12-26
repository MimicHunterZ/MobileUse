import { defineConfig } from "tsdown";

const bundled = [/^@mimichunterz\//, "es-module-lexer", "yaml", "@sinclair/typebox"];

export default defineConfig({
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
    worker: "src/code-mode/worker.ts",
    "daemon-bin": "../mobileuse-daemon/dist/daemon-bin.mjs",
    "adb-watch": "../mobileuse-daemon/dist/adb-watch.mjs",
    "log-watch": "../mobileuse-daemon/dist/log-watch.mjs",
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
  copy: [
    "../mobileuse-daemon/dist/mobileuse-*",
    { from: "../../.agents/skills/mobileuse", to: "dist/skills" },
  ],
});
