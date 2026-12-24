import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

test("the installed tap reference covers the CLI usage and only tap receipt fields", () => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-tap-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const skill = join(home, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const index = readFileSync(join(skill, "SKILL.md"), "utf8");
  expect(index).toContain("[tap](references/tap.md)");
  const page = readFileSync(join(skill, "references/tap.md"), "utf8");
  const options = { cwd: home, env: { MUSE_HOME: home }, encoding: "utf8" } as const;
  const help = JSON.parse(execFileSync(process.execPath, [bin, "tap", "--help"], options));
  const usages: string[] = help.data.commands.filter((line: string) => line.startsWith("tap "));
  expect(usages).toHaveLength(1);
  expect(page).toContain(`muse ${usages[0]}\n`);
  expect(usages[0]).toContain("@ref|x,y");
  expect(usages[0]).toContain("--format text|json");
  const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
  expect(fields.sort()).toEqual(["delivery", "deviceId", "point", "target", "ui", "via"]);
  const failure = spawnSync(process.execPath, [bin, "tap", "@1", "3,4", "--pretty"], options);
  expect(failure.status).toBe(2);
  const { error } = JSON.parse(failure.stdout);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { delivery: "not_sent" } });
  expect(index).toContain(error.data.delivery);
});
