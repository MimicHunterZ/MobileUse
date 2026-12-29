import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import logcat from "./fixtures/logcat/samples.json" with { type: "json" };
import { cli, rawLogInput, withLogCli } from "./log-replay.ts";

const app = "io.github.mimichunterz.mobileuse.demo.logs";
const transportId = "1";

function logcatInput(home: string, info: Buffer, bytes: Buffer) {
  const prefix = ["-t", transportId, "shell", "-T"];
  const identities = join(home, "identities");
  const records = join(home, "records");
  const inputs = [
    [identities, [...prefix, logcat.identities]],
    [records, [...prefix, logcat.logcat]],
  ];
  // Each recorded read can occur only once and in capture order.
  writeFileSync(
    join(home, "adb"),
    `#!${process.execPath}
const fs = require("node:fs")
const [path, args] = ${JSON.stringify(inputs)}.find(([file]) => fs.existsSync(file))
require("node:assert/strict").deepEqual(process.argv.slice(2), args)
const raw = fs.readFileSync(path)
fs.unlinkSync(path)
fs.writeFileSync(1, raw)
`,
    { mode: 0o700 },
  );
  return async (read: () => Promise<string>) => {
    writeFileSync(identities, info);
    writeFileSync(records, bytes);
    const key = "PATH";
    const previous = process.env[key];
    process.env[key] = home;
    try {
      const stdout = await read();
      expect([identities, records].map(existsSync)).toEqual([false, false]);
      return stdout;
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  };
}

const unlockOnFirst = `
  import { execFileSync } from "node:child_process"
  import { channel } from "node:diagnostics_channel"
  import { FrameDecoder } from "@mimichunterz/mobileuse-rpc"
  import { LOGS_DELIVER } from "@mimichunterz/mobileuse-protocol"
  const calls = []
  let received, batch, unlock
  // Observe the actual inbound frame only after the CLI starts reading.
  channel("net.client.socket").subscribe(({ socket }) => {
    const decoder = new FrameDecoder()
    socket.once("resume", () => socket.on("data", chunk => {
      for (const frame of decoder.push(chunk)) {
        const { method, params } = JSON.parse(frame)
        if (method === LOGS_DELIVER) received = params.payload.records
      }
    }))
  })
  try {
    await mobileuse.logs({
      since: "2m",
      onRecord(row) {
        calls.push(row)
        if (calls.length !== 1) return
        batch = received
        const json = execFileSync(process.execPath, [${JSON.stringify(cli)}, "unlock"], { encoding: "utf8" })
        unlock = JSON.parse(json).data
      }
    })
  } catch (error) {
    const { locks } = await mobileuse.locks()
    return { code: error.code, batch, calls, unlock, locks }
  }`;

it.each(logcat.samples)(
  "CLI attributes API $api records after process exit and stops the batch when a second CLI unlocks",
  async (sample) => {
    const { api, pid, uid, fingerprint } = sample;
    const file = `logcat/api-${api}`;
    const info = rawLogInput(`${file}.txt.gz`, sample.identitiesSHA256);
    const bytes = rawLogInput(`${file}.bin.gz`, sample.sha256);
    const model = fingerprint.split("/")[1];
    const osVersion = fingerprint.split(":")[1]?.split("/")[0];
    if (!model || !osVersion) throw new Error(`Bad device fingerprint: ${fingerprint}`);
    const id = "logcat-replay";
    await withLogCli(
      { id, platform: "android", transportId, model, osVersion, state: "online" },
      async (invoke, { home, lock, run }) => {
        const replay = logcatInput(home, info, bytes);
        function logs(since: string, level: string) {
          return replay(() =>
            invoke(
              "--since",
              since,
              "--app",
              app,
              "--pid",
              String(pid),
              "--tag",
              "Login",
              "--tag",
              "Auth",
              "--level",
              level,
            ),
          );
        }
        const history = await logs("2m", "info");
        const rows = history
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line));
        const token = `Console-${pid}`;
        const common = { pid, uid, app, tid: pid, source: "logcat", buffer: "main" };
        expect(rows).toMatchObject([
          { ...common, level: "info", tag: "Login", message: `${token} info` },
          { ...common, level: "warn", tag: "Login", message: `${token} warning` },
          { ...common, level: "error", tag: "Auth", message: `${token} error\nsecond line` },
        ]);
        for (const row of rows) expect(row).not.toHaveProperty("process");
        expect(JSON.parse(await logs("2m", "error"))).toEqual(rows[2]);
        expect(await logs("1ms", "info")).toBe("");
        const result = JSON.parse(await replay(() => run(unlockOnFirst)));
        expect(result.data).toEqual({
          code: "LOCK_REQUIRED",
          batch: rows,
          calls: [rows[0]],
          unlock: { released: true, deviceId: id, lockId: lock },
          locks: [],
        });
      },
    );
  },
  15000,
);
