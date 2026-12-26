import { expect, test } from "vitest";
import { install } from "./install.ts";

test("the installed log references separate page queries from explicit file exports", () => {
  const { run, reference } = install();
  const commands = run(["logs", "export", "--help"], 0).data.commands;
  const query = reference("logs", commands);
  const save = reference("logs export", commands);
  expect(query.usages).toHaveLength(1);
  expect(query.usages[0]).toContain("[--follow]");
  expect(query.page).toContain("`data.endCursor`");
  expect(save.usages).toHaveLength(1);
  expect(save.usages[0]).toMatch(/ --output <path>$/);
  expect(save.usages[0]).not.toContain("--follow");
  expect(run(["logs", "export"], 2).error.message).toContain("--output");
  expect(run(["logs", "--clear", "--follow"], 2).error.code).toBe("INVALID_ARGS");
  const lock = reference("lock", commands);
  expect(lock.page).toContain("MOBILEUSE_LOG_BUFFER");
  expect(lock.page).toContain("MOBILEUSE_SYSTEM_LOG_BUFFER");
});
