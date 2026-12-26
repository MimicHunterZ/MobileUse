import { expect, test } from "vitest";
import { install } from "./install.ts";

test.each(["swipe", "drag"])(
  "%s has two CLI usages and one reference with its own receipt fields",
  (action) => {
    const { run, reference, index } = install();
    const { page, usages } = reference(action, run([action, "--help"], 0).data.commands);
    expect(usages).toHaveLength(2);
    expect(usages.filter((line) => line.includes("--distance"))).toEqual([
      expect.stringContaining("up|down|left|right"),
    ]);
    expect(index.split(`[${action}](references/${action}.md)`)).toHaveLength(2);
    for (const usage of usages) {
      expect(usage).toContain("--duration MS");
      expect(usage).toContain("300");
    }
    const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
    expect(fields.sort()).toEqual([
      "delivery",
      "deviceId",
      "end",
      ...(action === "drag" ? ["endTarget"] : []),
      "logs",
      "point",
      "target",
      "ui",
      "via",
    ]);
  },
);
