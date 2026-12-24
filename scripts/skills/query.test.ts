import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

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
    const home = mkdtempSync(join(tmpdir(), "mobileuse-install-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const skill = join(home, "mobileuse");
    cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
    const index = readFileSync(join(skill, "SKILL.md"), "utf8");
    expect(index).toContain(`[${command}](references/${command}.md)`);
    const page = readFileSync(join(skill, `references/${command}.md`), "utf8");

    const env = { MUSE_HOME: home };
    const help = JSON.parse(
      execFileSync(process.execPath, [bin, command, "--help"], {
        cwd: home,
        env,
        encoding: "utf8",
      }),
    );
    const usages: string[] = help.data.commands.filter((line: string) =>
      line.startsWith(`${command} `),
    );
    expect(usages).toHaveLength(1);
    expect(page).toContain(`muse ${usages[0]}\n`);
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
    const failure = spawnSync(process.execPath, [bin, command, invalid], {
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
  },
);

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
