import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { AdbForwards } from "./adb-forwards.ts";
import type { ForwardHandle } from "./device.ts";

vi.mock(import("node:crypto"), async (original) => {
  const crypto = await original();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});

function tempHome() {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-forwards-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

it("requires exactly one complete endpoint on a forward handle", () => {
  const unix = { path: "/tmp/socket", async close() {} };
  const tcp = { host: "127.0.0.1", port: 41234, async close() {} };
  const mixed = { ...unix, ...tcp };
  expectTypeOf(unix).toExtend<ForwardHandle>();
  expectTypeOf(tcp).toExtend<ForwardHandle>();
  expectTypeOf(mixed).not.toExtend<ForwardHandle>();
  expectTypeOf({ ...unix, port: 41234 }).not.toExtend<ForwardHandle>();
  expectTypeOf({ ...tcp, path: undefined }).not.toExtend<ForwardHandle>();

  const handles: ForwardHandle[] = [unix, tcp];
  for (const handle of handles) {
    // @ts-expect-error A union reference must not add a Unix address to a TCP handle.
    handle.path = "/tmp/other";
    // @ts-expect-error A union reference must not add a TCP address to a Unix handle.
    handle.host = "localhost";
    // @ts-expect-error The port is part of the same immutable address.
    handle.port = 50000;
  }
});

it.each(["41234xyz", "4.5", "1e4", "41234\n54321", "0", "65536"])(
  "rejects malformed output %j without attempting to remove a guessed port",
  async (stdout) => {
    const home = tempHome();
    // Trigger rollback if the output is mistakenly accepted.
    writeFileSync(join(home, "forwards"), "");
    const calls: string[][] = [];
    const forwards = new AdbForwards(home, async (args) => {
      calls.push(args);
      return { stdout };
    });
    await expect(forwards.openTcp("demo", 9200)).rejects.toThrow("Unexpected adb forward port");
    expect(calls).toEqual([["-s", "demo", "forward", "tcp:0", "tcp:9200"]]);
  },
);

it.each([
  { listing: "demo tcp:41234 tcp:9200", remove: true },
  { listing: "other tcp:41234 tcp:9200", remove: false },
  { listing: "demo tcp:41235 tcp:9200", remove: false },
  { listing: "demo tcp:41234 tcp:9999", remove: false },
  { listing: "", remove: false },
  { listing: undefined, remove: false },
])(
  "checks ownership on TCP registration failure with listing $listing",
  async ({ listing, remove }) => {
    const home = tempHome();
    const records = join(home, "forwards");
    writeFileSync(records, "");
    const calls: string[][] = [];
    const forwards = new AdbForwards(home, async (args) => {
      calls.push(args);
      if (args[1] === "--list") {
        if (listing === undefined) throw new Error("adb unavailable");
        return { stdout: listing };
      }
      return { stdout: "41234\n" };
    });
    await expect(forwards.openTcp("demo", 9200)).rejects.toMatchObject({ path: records });
    const expected = [
      ["-s", "demo", "forward", "tcp:0", "tcp:9200"],
      ["forward", "--list"],
    ];
    if (remove) expected.push(["-s", "demo", "forward", "--remove", "tcp:41234"]);
    expect(calls).toEqual(expected);
  },
);

it("never unlinks a pre-existing lease if exclusive registration fails", async () => {
  const home = tempHome();
  const id = randomUUID();
  const record = join(home, "forwards", id);
  mkdirSync(dirname(record));
  writeFileSync(record, "existing lease");
  vi.mocked(randomUUID).mockReturnValueOnce(id);
  const forwards = new AdbForwards(home, async (args) => ({
    stdout: args[1] === "--list" ? "demo tcp:41234 tcp:9200" : "41234",
  }));
  await expect(forwards.openTcp("demo", 9200)).rejects.toMatchObject({
    code: "EEXIST",
    path: record,
  });
  expect(readFileSync(record, "utf8")).toBe("existing lease");
});

it("closes a valid TCP forward once, sharing completion across callers", async () => {
  const home = tempHome();
  const calls: string[][] = [];
  const forwards = new AdbForwards(home, async (args) => {
    calls.push(args);
    return { stdout: args[1] === "--list" ? "demo tcp:65535 tcp:1\n" : "65535\r\n" };
  });
  const handle = await forwards.openTcp("demo", 1);
  expect(handle.port).toBe(65535);
  const closing = handle.close();
  expect(handle.close()).toBe(closing);
  await closing;
  expect(calls).toEqual([
    ["-s", "demo", "forward", "tcp:0", "tcp:1"],
    ["forward", "--list"],
    ["-s", "demo", "forward", "--remove", "tcp:65535"],
  ]);
  expect(readdirSync(join(home, "forwards"))).toEqual([]);
});

it("recovers a matching Unix forward while leaving malformed TCP records alone", async () => {
  const home = tempHome();
  const records = join(home, "forwards");
  const { pid, status } = spawnSync(process.execPath, ["-e", ""]);
  expect(status).toBe(0);
  let local = "";
  const removed: string[][] = [];
  const forwards = new AdbForwards(home, async (args) => {
    if (args[3] === "--no-rebind") local = args[4] ?? "";
    if (args[3] === "--remove") removed.push(args);
    return { stdout: `demo ${local} localabstract:mobileuse_42\ndemo tcp:41234 tcp:9200\n` };
  });
  const handle = await forwards.open("demo", "mobileuse_42");
  const dir = dirname(handle.path);
  onTestFinished(() => {
    if (existsSync(dir)) rmdirSync(dir);
  });
  expect(local).toBe(`localfilesystem:${handle.path}`);
  const [id] = readdirSync(records);
  if (!id) throw new Error("Missing forward record");
  const record = join(records, id);
  writeFileSync(
    record,
    JSON.stringify({ id, kind: "unix", deviceId: "demo", socketName: "mobileuse_42", pid }),
  );
  const invalid = randomUUID();
  writeFileSync(
    join(records, invalid),
    JSON.stringify({ kind: "tcp", deviceId: "demo", localPort: "41234", remotePort: 9200, pid }),
  );
  forwards.recover();
  await forwards.drain();
  expect(removed).toEqual([["-s", "demo", "forward", "--remove", local]]);
  expect(existsSync(dir)).toBe(false);
  expect(readdirSync(records)).toEqual([invalid]);
});
