import { defineConfig } from "vitest/config";

/** Device e2e: needs a connected Android device or emulator; run with `pnpm e2e:android`. */
export default defineConfig({
  test: {
    include: ["e2e/**/*.test.ts"],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
