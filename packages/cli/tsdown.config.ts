import { execFileSync } from "node:child_process";
import { defineConfig } from "tsdown";

const bundled = [/^@mimichunterz\//, "es-module-lexer", "yaml", "@sinclair/typebox"];

export default defineConfig({
  entry: {
    index: "src/index.ts",
    bin: "src/bin.ts",
    worker: "src/code-mode/worker.ts",
    "daemon-bin": "../mobileuse-daemon/dist/daemon-bin.mjs",
    "adb-watch": "../mobileuse-daemon/dist/adb-watch.mjs",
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
  onSuccess({ outDir }) {
    if (process.platform === "linux")
      execFileSync("bash", ["native/build-log-pipe.sh", outDir], { stdio: "inherit" });
  },
  copy: [
    "../mobileuse-daemon/dist/mobileuse-*",
    { from: "../../.agents/skills/mobileuse", to: "dist/skills" },
  ],
});
