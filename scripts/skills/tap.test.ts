import { expect, test } from "vitest";
import { install } from "./install.ts";

test.each([
  { action: "tap", timing: undefined },
  { action: "key", timing: undefined },
  { action: "doubletap", timing: { option: "interval", default: 100 } },
  { action: "longpress", timing: { option: "duration", default: 1000 } },
])("installed $action usage and fields agree with the CLI", ({ action, timing }) => {
  const { run, reference, index } = install();
  const { page, usages } = reference(action, run([action, "--help"], 0).data.commands);
  expect(usages).toHaveLength(1);
  expect(usages[0]).toContain(action === "key" ? "<HOME|BACK|ENTER|DELETE>" : "@ref|x,y");
  expect(usages[0]).toContain("--format text|json");
  if (timing) {
    expect(usages[0]).toContain(`--${timing.option} MS`);
    expect(usages[0]).toContain(`${timing.default} ms`);
    const row = page.split("\n").find((line) => line.startsWith(`| \`--${timing.option} MS\``));
    expect(row).toContain(`| \`${timing.default}\` |`);
    expect(row).toContain("2147483647");
  }
  const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
  expect(fields.sort()).toEqual([
    "delivery",
    "deviceId",
    ...(action === "key" ? ["key", "logs"] : ["logs", "point", "target"]),
    "ui",
    "via",
  ]);
  const target = action === "key" ? "HOME" : "@1";
  const { error } = run([action, target, "3,4", "--pretty"], 2);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { delivery: "not_sent" } });
  expect(index).toContain(error.data.delivery);
});
