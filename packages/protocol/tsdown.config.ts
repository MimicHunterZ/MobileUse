import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  deps: { alwaysBundle: [/^@sinclair\/typebox(\/|$)/] },
  copy: { from: "node_modules/@sinclair/typebox/license", rename: "TypeBox-LICENSE" },
  dts: true,
  clean: true,
});
