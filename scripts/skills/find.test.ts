import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

test("the installed find reference matches CLI help, JSON fields and argument errors", () => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-install-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const skill = join(home, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const index = readFileSync(join(skill, "SKILL.md"), "utf8");
  expect(index).toContain("[find](references/find.md)");
  const page = readFileSync(join(skill, "references/find.md"), "utf8");

  const env = { MUSE_HOME: home };
  const help = JSON.parse(
    execFileSync(process.execPath, [bin, "find", "--help"], { cwd: home, env, encoding: "utf8" }),
  );
  const usages: string[] = help.data.commands.filter((line: string) => line.startsWith("find "));
  expect(usages).toHaveLength(1);
  expect(page).toContain(`muse ${usages[0]}\n`);
  for (const field of ["data.matches[].ref", "data.snapshotId", "data.snapshotPath"]) {
    expect(page).toContain(field);
  }
  const failure = spawnSync(process.execPath, [bin, "find", "--exact"], {
    cwd: home,
    env,
    encoding: "utf8",
  });
  expect(failure.status).toBe(2);
  const result = JSON.parse(failure.stdout);
  expect(result.error.code).toBe("INVALID_ARGS");
  for (const key of [...Object.keys(help), ...Object.keys(result), result.meta.schema]) {
    expect(index).toContain(key);
  }
  const exitRow = index.split("\n").find((row) => row.startsWith(`| ${failure.status} |`));
  expect(exitRow).toContain(result.error.code);
});

test("the manual includes the timeout bound enforced before dispatch", () => {
  const result = spawnSync(process.execPath, [bin, "find", "login", "--timeout", "2147483648ms"], {
    encoding: "utf8",
  });
  expect(result.status).toBe(2);
  const error = JSON.parse(result.stdout).error;
  expect(error.code).toBe("INVALID_ARGS");
  expect(error.message).toContain("2147483647ms");
  const index = readFileSync(join(root, ".agents/skills/mobileuse/SKILL.md"), "utf8");
  expect(index).toContain("2147483647ms");
});
