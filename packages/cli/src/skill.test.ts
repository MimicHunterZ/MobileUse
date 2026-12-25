import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { CLI_VERSION, runCli } from "./index.ts";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-skill-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "mobileuse");
  const install = () => runCli(["skill", "install", "--dir", dir]);
  return { dir, path, install };
}

it("installs the versioned Skill locally and refuses to overwrite edits", async () => {
  const { dir, path, install } = fixture();
  expect(JSON.parse((await install()).stdout)).toMatchObject({
    ok: true,
    command: "skill install",
    data: { path, version: CLI_VERSION },
  });
  const index = readFileSync(join(path, "SKILL.md"), "utf8");
  expect(index).toContain(`version: "${CLI_VERSION}"`);
  expect(index).toContain("[skill install](references/skill-install.md)");
  const page = join(path, "references/skill-install.md");
  writeFileSync(page, "local edits");
  expect((await install()).exitCode).toBe(2);
  expect(readFileSync(page, "utf8")).toBe("local edits");
  expect(readdirSync(dir)).toEqual(["mobileuse"]);
});

it("does not follow a symlink at the installation target", async () => {
  const { dir, path, install } = fixture();
  symlinkSync(dir, path, "dir");
  expect((await install()).exitCode).toBe(2);
  expect(readdirSync(dir)).toEqual(["mobileuse"]);
});

it("rejects malformed Skill commands before installation", async () => {
  for (const args of [
    [],
    ["add"],
    ["install", "extra"],
    ["install", "--dir"],
    ["install", "--device", "test"],
    ["install", "--timeout", "1s"],
  ]) {
    expect((await runCli(["skill", ...args])).exitCode).toBe(2);
  }
});
