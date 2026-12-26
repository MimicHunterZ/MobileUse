import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

export function install() {
  const cwd = mkdtempSync(join(tmpdir(), "mobileuse-cli-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const home = join(cwd, "home");
  const skill = join(cwd, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const index = readFileSync(join(skill, "SKILL.md"), "utf8");
  function run(args: string[], exit: number) {
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd,
      env: { MOBILEUSE_HOME: home },
      encoding: "utf8",
    });
    expect(result.status, args.join(" ")).toBe(exit);
    expect(existsSync(home)).toBe(false);
    return JSON.parse(result.stdout);
  }
  function reference(command: string, commands: string[]) {
    const path = `references/${command.replaceAll(" ", "-")}.md`;
    expect(index).toContain(`[${command}](${path})`);
    const page = readFileSync(join(skill, path), "utf8");
    const usages = commands.filter((line) => {
      const [name, sub] = line.split(" ");
      const nested = `${name} ${sub}`;
      return (index.includes(`[${nested}](references/`) ? nested : name) === command;
    });
    for (const usage of usages) expect(page).toContain(`mobileuse ${usage}\n`);
    return { page, usages };
  }
  return { run, reference, index };
}
