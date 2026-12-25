import { expect, test } from "vitest";
import { createMobileUse } from "./cli.ts";

test("preserves CLI errors for empty and missing input format values", () => {
  const mobileuse = createMobileUse();
  try {
    for (const args of [["--format="], ["--format", ""]]) {
      expect(mobileuse.error(2, "tap", "1,2", ...args)).toMatchObject({
        code: "INVALID_ARGS",
        message: "Invalid tap option --format",
      });
    }
    expect(mobileuse.error(2, "tap", "1,2", "--format")).toMatchObject({
      code: "INVALID_ARGS",
      message: "Missing value for option --format",
    });
  } finally {
    mobileuse.close();
  }
});
