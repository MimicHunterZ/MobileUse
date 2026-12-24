import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");
const bin = join(root, "packages/cli/src/bin.ts");

function install() {
  const cwd = mkdtempSync(join(tmpdir(), "muse-cli-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const home = join(cwd, "home");
  const skill = join(cwd, "mobileuse");
  cpSync(join(root, ".agents/skills/mobileuse"), skill, { recursive: true });
  const index = readFileSync(join(skill, "SKILL.md"), "utf8");
  function run(args: string[], exit: number) {
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd,
      env: { MUSE_HOME: home },
      encoding: "utf8",
    });
    expect(result.status, args.join(" ")).toBe(exit);
    expect(existsSync(home)).toBe(false);
    return JSON.parse(result.stdout);
  }
  const help: string[] = run(["--help"], 0).data.commands;
  function checkPage(command: string, fields: string[]) {
    const path = `references/${command.replaceAll(" ", "-")}.md`;
    expect(index).toContain(`[${command}](${path})`);
    const page = readFileSync(join(skill, path), "utf8");
    const usages = help.filter((line) => line === command || line.startsWith(`${command} `));
    expect(usages).toHaveLength(1);
    expect(page).toContain(`muse ${usages[0]}\n`);
    for (const field of fields) expect(page).toContain(`\`data.${field}\``);
  }
  return { run, checkPage };
}

test("daemon queries return the documented offline receipts without starting mused", () => {
  const { run, checkPage } = install();
  for (const [sub, offline, online] of [
    [
      "status",
      { running: false },
      ["version", "protocol", "pid", "uptimeMs", "devices", "apps", "locks"],
    ],
    ["stop", { stopping: false, running: false }, []],
  ] as const) {
    const command = `daemon ${sub}`;
    const reply = run(["daemon", sub], 0);
    expect(reply).toMatchObject({ ok: true, command });
    expect(reply.data).toEqual(offline);
    checkPage(command, [...Object.keys(reply.data), ...online]);
  }
});

test("device and app references expose the fields needed to select a process", () => {
  const { checkPage } = install();
  checkPage("devices", [
    "devices[].id",
    "devices[].state",
    "devices[].platform",
    "devices[].lock",
    "devices[].lock.lockId",
    "devices[].lock.expiresIn",
  ]);
  checkPage("apps", [
    "apps[].target",
    "apps[].deviceId",
    "apps[].appId",
    "apps[].pid",
    "apps[].foreground",
    "apps[].modules",
  ]);
});

test("lock TTL is checked before connecting but ignored for help", () => {
  const { run } = install();
  expect(run(["lock", "--ttl", "0s", "--help"], 0).command).toBe("help");
  expect(run(["lock", "--ttl", "0s"], 2).error.code).toBe("INVALID_ARGS");
});

test("lock references cover acquisition, inspection and release", () => {
  const { checkPage } = install();
  const fields = ["lockId", "deviceId", "note", "since", "expiresIn"];
  checkPage("lock", fields);
  checkPage(
    "locks",
    fields.map((key) => `locks[].${key}`),
  );
  checkPage("unlock", ["released", "deviceId", "lockId"]);
});

test("environment commands reject invalid arguments without starting mused", () => {
  const { run } = install();
  for (const args of [
    ["daemon", "status", "--full"],
    ["daemon", "stop", "extra"],
    ["devices", "--pretty", "--pretty"],
    ["apps", "--app", "demo"],
    ["locks", "-d", "A"],
    ["lock", "-d", "A", "--device", "B"],
    ["unlock", "--lock", "a", "-l", "b"],
  ]) {
    expect(run(args, 2).error.code).toBe("INVALID_ARGS");
  }
}, 30_000);
