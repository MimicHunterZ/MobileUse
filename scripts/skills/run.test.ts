import { expect, test } from "vitest";
import { install } from "./install.ts";

test("run help and installed skill describe the script-selected JSON result", () => {
  const { run, reference } = install();
  const help = run(["run", "--help"], 0);
  const { page, usages } = reference("run", help.data.commands);
  expect(usages).toContainEqual(expect.stringContaining("[code]"));
  expect(usages).toContainEqual(expect.stringContaining("--file path"));
  expect(page).toContain("mobileuse run --file task.ts");
  expect(page).toContain("`data`");
  expect(page).toContain("任意 JSON 值");
  expect(page).toContain("`null`");
});
