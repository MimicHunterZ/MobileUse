import { expect, test } from "vitest";
import { parse } from "yaml";
import { install } from "./install.ts";

test("installed skill metadata matches the CLI and protocol versions", () => {
  const { run, index } = install();
  const { cli, protocol } = run(["--version"], 0).data;
  const [header] = index.split("\n---", 1);
  expect(parse(header ?? "").metadata).toMatchObject({
    version: cli,
    "protocol-version": String(protocol),
  });
});

function environment() {
  const { run, reference } = install();
  const help = run(["--help"], 0);
  function checkPage(command: string, fields: string[]) {
    const { page, usages } = reference(command, help.data.commands);
    expect(usages).toHaveLength(1);
    for (const field of fields) expect(page).toContain(`\`data.${field}\``);
  }
  return { run, checkPage };
}

test("daemon queries return the documented offline receipts without starting mobileuse-daemon", () => {
  const { run, checkPage } = environment();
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
  const { checkPage } = environment();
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

test("the Android setup reference covers the toolchain and optional cleanup warnings", () => {
  const { checkPage } = environment();
  checkPage("setup android", [
    "path",
    "compilerVersion",
    "snippetVersion",
    "android",
    "d8",
    "warnings",
  ]);
});

test("lock TTL is checked before connecting but ignored for help", () => {
  const { run } = install();
  expect(run(["lock", "--ttl", "0s", "--help"], 0).command).toBe("help");
  expect(run(["lock", "--ttl", "0s"], 2).error.code).toBe("INVALID_ARGS");
});

test("lock references cover acquisition, inspection and release", () => {
  const { checkPage } = environment();
  const fields = ["lockId", "deviceId", "note", "since", "expiresIn"];
  checkPage("lock", fields);
  checkPage(
    "locks",
    fields.map((key) => `locks[].${key}`),
  );
  checkPage("unlock", ["released", "deviceId", "lockId"]);
});

test("environment commands reject invalid arguments without starting mobileuse-daemon", () => {
  const { run } = install();
  for (const args of [
    ["setup"],
    ["setup", "ios"],
    ["setup", "android", "extra"],
    ["setup", "android", "--device", "A"],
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
