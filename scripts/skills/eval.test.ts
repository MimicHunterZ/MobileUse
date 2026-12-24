import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

test("the installed eval reference matches CLI source choices, runtime options and receipts", () => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-eval-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const skill = join(home, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const options = { cwd: home, env: { MUSE_HOME: home }, encoding: "utf8" } as const;
  const help = JSON.parse(
    execFileSync(
      process.execPath,
      [bin, "eval", "--file", "missing.kt", "--thread", "bad", "--help"],
      options,
    ),
  );
  const usages: string[] = help.data.commands.filter((line: string) => line.startsWith("eval "));
  expect(usages).toHaveLength(1);
  expect(usages[0]).toContain("[@ref|obj_…] <code|--file path>");
  expect(usages[0]).toContain("--runtime native|flutter");
  expect(usages[0]).toContain("--thread main|worker");
  expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain("[eval](references/eval.md)");
  const page = readFileSync(join(skill, "references/eval.md"), "utf8");
  expect(page).toContain(`muse ${usages[0]}\n`);
  const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
  expect(fields.sort()).toEqual(["target", "thread", "value"]);
  const failed = spawnSync(process.execPath, [bin, "eval", "--file", "missing.kt"], options);
  expect(failed.status).toBe(2);
  const { error } = JSON.parse(failed.stdout);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
  for (const name of ["error.data.execution", error.data.execution, "failed", "unknown"]) {
    expect(page).toContain(name);
  }
});
