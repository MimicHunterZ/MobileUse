import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

test.each([
  { action: "tap", timing: undefined },
  { action: "key", timing: undefined },
  { action: "doubletap", timing: { option: "interval", default: 100 } },
  { action: "longpress", timing: { option: "duration", default: 1000 } },
])("installed $action usage and fields agree with the CLI", ({ action, timing }) => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-tap-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const skill = join(home, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const index = readFileSync(join(skill, "SKILL.md"), "utf8");
  expect(index).toContain(`[${action}](references/${action}.md)`);
  const page = readFileSync(join(skill, `references/${action}.md`), "utf8");
  const options = { cwd: home, env: { MUSE_HOME: home }, encoding: "utf8" } as const;
  const help = JSON.parse(execFileSync(process.execPath, [bin, action, "--help"], options));
  const usages: string[] = help.data.commands.filter((line: string) =>
    line.startsWith(`${action} `),
  );
  expect(usages).toHaveLength(1);
  expect(page).toContain(`muse ${usages[0]}\n`);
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
    ...(action === "key" ? ["key"] : ["point", "target"]),
    "ui",
    "via",
  ]);
  const target = action === "key" ? "HOME" : "@1";
  const failure = spawnSync(process.execPath, [bin, action, target, "3,4", "--pretty"], options);
  expect(failure.status).toBe(2);
  const { error } = JSON.parse(failure.stdout);
  expect(error).toMatchObject({ code: "INVALID_ARGS", data: { delivery: "not_sent" } });
  expect(index).toContain(error.data.delivery);
});
