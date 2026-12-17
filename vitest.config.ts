import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/*.test.ts",
      "protocol/**/*.test.ts",
      "scripts/**/*.test.ts",
      "e2e/flutter/wait.test.ts",
    ],
    environment: "node",
  },
});
