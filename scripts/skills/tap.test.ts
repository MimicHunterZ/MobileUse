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
  expect(usages).toHaveLength(action === "key" ? 2 : 1);
  expect(usages[0]).toContain(action === "key" ? "<HOME|BACK|ENTER|DELETE>" : "@ref|x,y");
  if (action === "key") {
    expect(usages[1]).toContain("key action");
    const key = page.split("\n").find((line) => line.startsWith("| `data.key`"));
    for (const value of ["action", "HOME", "BACK", "ENTER", "DELETE"]) expect(key).toContain(value);
  }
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
    ...(action === "key" ? ["key"] : ["point", "target"]),
    "ui",
    "via",
  ]);
  const target = action === "key" ? "HOME" : "@1";
  const { error } = run([action, target, "3,4", "--pretty"], 2);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { delivery: "not_sent" } });
  expect(index).toContain(error.data.delivery);
});

test.each(["type", "fill"])(
  "installed %s usage and receipt describe only its SDK action",
  (action) => {
    const { run, reference } = install();
    const { page, usages } = reference(action, run([action, "--help"], 0).data.commands);
    expect(usages).toEqual([`${action} <text> (Android SDK) [--format text|json]`]);
    expect(page).toContain(`| \`data.action\` | \`${action}\` |`);
    expect(page).toContain("| `data.via` | `sdk` |");
    expect(page).toContain("| `data.ui` | `object` | 必有 |");
    expect(run([action, "@12", "text"], 2).error.data).toEqual({ delivery: "not_sent" });
  },
);
