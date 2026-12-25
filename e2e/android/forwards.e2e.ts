import { execFileSync } from "node:child_process";
import { existsSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { APP_ID, installDemo } from "./demo.ts";
import { adb, device, forwardList, startActivity } from "./device.ts";

beforeAll(installDemo);

function session() {
  const mobileuse = createMobileUse({ android: { device, app: APP_ID } });
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    // A failed assertion after SIGKILL must not strand the crashed daemon's forwards.
    if (!mobileuse("daemon", "status").running) mobileuse("devices");
    mobileuse.close();
  }
  onTestFinished(close);
  return { mobileuse, close };
}

async function connect(mobileuse: MobileUse) {
  adb(device, "shell", "am", "force-stop", APP_ID);
  const before = new Set(forwardList());
  await startActivity(mobileuse, APP_ID, ".MainActivity");
  const pid = adb(device, "shell", "pidof", APP_ID).trim();
  const rows = forwardList().filter(
    (row) =>
      !before.has(row) &&
      row.startsWith(`${device} `) &&
      row.endsWith(` localabstract:mobileuse_${pid}`),
  );
  expect(rows).toHaveLength(1);
  const row = rows[0] as string;
  const local = row.split(" ")[1] as string;
  expect(local).toMatch(/^localfilesystem:\/tmp\/mobileuse-adb-[a-f0-9-]+\/socket$/);
  return { row, local, path: local.slice("localfilesystem:".length) };
}

function processes() {
  const list = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: Infinity,
  });
  const parents = new Map<number, number>();
  const trackers: number[] = [];
  for (const line of list.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    parents.set(pid, Number(match[2]));
    if (line.trimEnd().endsWith(" track-devices -l")) trackers.push(pid);
  }
  return { parents, trackers };
}

async function crash(mobileuse: MobileUse) {
  const { pid } = mobileuse("daemon", "status");
  const { parents, trackers } = processes();
  const tracker = trackers.find((child) => {
    let ancestor = parents.get(child);
    while (ancestor && ancestor !== pid) ancestor = parents.get(ancestor);
    return ancestor === pid;
  });
  expect(tracker, "Missing daemon adb track-devices process").toBeDefined();
  process.kill(pid, "SIGKILL");
  await expect.poll(() => mobileuse("daemon", "status").running).toBe(false);
  await expect.poll(() => processes().parents.has(tracker as number)).toBe(false);
}

it("releases its own forward when the app disconnects", async () => {
  const { row, path } = await connect(session().mobileuse);
  adb(device, "shell", "am", "force-stop", APP_ID);
  await expect.poll(forwardList).not.toContain(row);
  await expect.poll(() => existsSync(path)).toBe(false);
});

it("waits for its active forward to be removed on daemon stop", async () => {
  const { mobileuse, close } = session();
  const { row, path } = await connect(mobileuse);
  close();
  expect(forwardList()).not.toContain(row);
  expect(existsSync(path)).toBe(false);
});

it("recovers an abandoned forward only when its own home restarts", async () => {
  const { mobileuse: owner } = session();
  const { row, path } = await connect(owner);
  await crash(owner);
  const other = createMobileUse({ android: { device, app: APP_ID } });
  try {
    other("devices");
  } finally {
    other.close();
  }
  expect(forwardList()).toContain(row);
  owner("devices");
  await expect.poll(forwardList).not.toContain(row);
  await expect.poll(() => existsSync(path)).toBe(false);
});

it("keeps a local socket rebound to a different remote after a crash", async () => {
  const { mobileuse: owner, close } = session();
  const { local, path } = await connect(owner);
  const remote = `localabstract:mobileuse_rebound_${process.pid}`;
  try {
    await crash(owner);
    adb(device, "forward", local, remote);
    owner("devices");
    close();
    expect(forwardList()).toContain(`${device} ${local} ${remote}`);
    expect(existsSync(path)).toBe(true);
  } finally {
    if (forwardList().includes(`${device} ${local} ${remote}`)) {
      adb(device, "forward", "--remove", local);
      if (existsSync(path)) unlinkSync(path);
      rmdirSync(dirname(path));
    }
  }
});
