import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["e2e/*/*.e2e.ts"],
    tags: [{ name: "android-kotlin" }],
    environment: "node",
    testTimeout: 120_000,
    hookTimeout: 600_000,
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
