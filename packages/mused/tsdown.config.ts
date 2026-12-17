import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/daemon-bin.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  onSuccess:
    process.platform === "darwin"
      ? "xcrun --sdk macosx clang -mmacosx-version-min=15.6 -fobjc-arc -Wall -Wextra -Werror -framework Foundation native/indigo.m -o dist/muse-indigo"
      : undefined,
});
