import { expect, test } from "vitest";
import { install } from "./install.ts";

test.each([
  { command: "locate", fields: ["ref", "location"], invalid: "55,66" },
  { command: "find", fields: ["matches[].ref", "snapshotId", "snapshotPath"], invalid: "--exact" },
  {
    command: "tree",
    fields: ["snapshotId", "snapshotPath", "tree", "pages", "screen", "counters", "truncated"],
    invalid: "--depth=0",
  },
])(
  "the installed $command reference matches CLI help, JSON fields and argument errors",
  ({ command, fields, invalid }) => {
    const { run, reference, index, errors } = install();
    const help = run([command, "--help"], 0);
    const { page, usages } = reference(command, help.data.commands);
    expect(usages).toHaveLength(1);
    for (const field of fields) {
      expect(page).toContain(`\`data.${field}\``);
    }
    if (command === "locate") {
      for (const kind of [
        "xml",
        "xmlSource",
        "compose",
        "swiftUI",
        "uiKit",
        "interfaceBuilder",
        "flutter",
        "unavailable",
      ]) {
        expect(page).toContain(`\`${kind}\``);
      }
      expect(page).not.toContain("uiKitStack");
    }
    const result = run([command, invalid], 2);
    expect(result.error.code).toBe("INVALID_ARGS");
    for (const key of [...Object.keys(help), ...Object.keys(result), result.meta.schema]) {
      expect(index).toContain(key);
    }
    expect(index).toContain("(references/errors.md)");
    const exitRow = errors.split("\n").find((row) => row.startsWith("| 2 |"));
    expect(exitRow).toContain(result.error.code);
  },
);

test("the manual includes the timeout bound enforced before dispatch", () => {
  const { run, index } = install();
  const { error } = run(["find", "login", "--timeout", "2147483648ms"], 2);
  expect(error.code).toBe("INVALID_ARGS");
  expect(error.message).toContain("2147483647ms");
  expect(index).toContain("2147483647ms");
});
