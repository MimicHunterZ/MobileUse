import { expect, test } from "vitest";
import { install } from "./install.ts";

test("the installed eval reference matches CLI source choices, runtime options and receipts", () => {
  const { run, reference } = install();
  const help = run(["eval", "--file", "missing.kt", "--thread", "bad", "--help"], 0);
  const { page, usages } = reference("eval", help.data.commands);
  expect(usages).toHaveLength(1);
  expect(usages[0]).toContain("[@ref|obj_…] <code|--file path>");
  expect(usages[0]).toContain("--runtime native|flutter");
  expect(usages[0]).toContain("--thread main|worker");
  const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
  expect(fields.sort()).toEqual(["target", "thread", "value"]);
  const { error } = run(["eval", "--file", "missing.kt"], 2);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
  for (const name of ["error.data.execution", error.data.execution, "failed", "unknown"]) {
    expect(page).toContain(name);
  }
});
