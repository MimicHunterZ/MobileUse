import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/daemon-bin.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
});
