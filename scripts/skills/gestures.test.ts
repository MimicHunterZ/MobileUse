import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

test.each(["swipe", "drag"])(
  "%s has two CLI usages and one reference with its own receipt fields",
  (action) => {
    const home = mkdtempSync(join(tmpdir(), "mobileuse-gesture-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const skill = join(home, "mobileuse");
    cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
    const help = JSON.parse(
      execFileSync(process.execPath, [bin, action, "--help"], {
        cwd: home,
        env: { MUSE_HOME: home },
        encoding: "utf8",
      }),
    );
    const usages: string[] = help.data.commands.filter((line: string) =>
      line.startsWith(`${action} `),
    );
    expect(usages).toHaveLength(2);
    expect(usages.filter((line) => line.includes("--distance"))).toEqual([
      expect.stringContaining("up|down|left|right"),
    ]);
    const index = readFileSync(join(skill, "SKILL.md"), "utf8");
    expect(index.split(`[${action}](references/${action}.md)`)).toHaveLength(2);
    const page = readFileSync(join(skill, `references/${action}.md`), "utf8");
    for (const usage of usages) {
      expect(usage).toContain("--duration MS");
      expect(usage).toContain("300");
      expect(page).toContain(`muse ${usage}\n`);
    }
    const fields = [...page.matchAll(/^\| `data\.(\w+)` \|/gm)].map((match) => match[1]);
    expect(fields.sort()).toEqual([
      "delivery",
      "deviceId",
      "end",
      ...(action === "drag" ? ["endTarget"] : []),
      "point",
      "target",
      "ui",
      "via",
    ]);
  },
);
