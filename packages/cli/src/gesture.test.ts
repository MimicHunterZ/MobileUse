import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, openSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonMethod, matchesDaemonResult } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { commandArgs, parseArgv } from "./argv.ts";
import { parseInput, scriptGestureArgs } from "./commands/input.ts";
import { runCli } from "./index.ts";

const tracks = [
  [
    [0, -0.2, 0.5],
    [150.5, 1.2, 0.5],
  ],
];
const inline = JSON.stringify(tracks);

it.each([undefined, "up", "cancel"] as const)(
  "maps CLI and script gestures to the same request and snapshots script coordinates (end=%s)",
  async (end) => {
    const args = commandArgs(
      parseArgv([
        "gesture",
        "@12",
        inline,
        ...(end ? ["--end", end] : []),
        "--format",
        "json",
        "--timeout",
        "2s",
      ]),
      { MOBILEUSE_LOCK: "token" },
    );
    if (args.path !== "gesture") throw new Error("Expected gesture");
    const points = structuredClone(tracks);
    const script = scriptGestureArgs(
      { target: "@12", tracks: points, ...(end && { end }) },
      { lock: "token", timeout: "2s" },
    );
    points.splice(0);
    const params = await parseInput(args, 1000);
    expect(params).toEqual({
      action: "gesture",
      target: { ref: 12 },
      endAction: end ?? "up",
      tracks,
      format: "json",
      deadlineMs: 3000,
      lock: "token",
    });
    expect(await parseInput(script, 1000)).toEqual(params);
    const receipt = {
      action: "gesture",
      deviceId: "sim",
      via: "dtuhid",
      target: "@12",
      delivery: "sent",
      release: "confirmed",
      plannedDurationMs: 150.5,
      actualDurationMs: 159,
      ui: { kind: "unavailable", code: "TIMEOUT", message: "Deadline" },
    };
    expect(matchesDaemonResult(DaemonMethod.INPUT, params, receipt)).toBe(true);
    expect(matchesDaemonResult(DaemonMethod.INPUT, params, { ...receipt, via: "indigo" })).toBe(
      end !== "cancel",
    );
  },
);

it("rejects malformed tracks and conflicting arguments before contacting the daemon", async () => {
  for (const args of [
    [""],
    ["{"],
    ["null"],
    ["[]"],
    ["[[]]"],
    ["[[[0,1,2]]]"],
    ["[[[0,1,2],[1,3]]]"],
    ["[[[0,1,2],[1,3,4,5]]]"],
    ["[[[-1,0,0],[1,0,0]]]"],
    ["[[[0,1,2],[0,1,2]]]"],
    ["[[[1,1,2],[0,1,2]]]"],
    ["[[[0,1,2],[2,1e309,0]]]"],
    ["[[[0,1,2],[2,null,0]]]"],
    [inline],
    ["@0", inline],
    ["100,100", inline],
    ["@12", inline, "extra"],
    ["@12", "--duration", "100"],
    ["--format", "yaml"],
    ["@12", inline, "--end", "stop"],
    ["--fingers", "2"],
  ]) {
    const result = await runCli(["gesture", ...args], { env: {} });
    expect(JSON.parse(result.stdout).error, JSON.stringify(args)).toMatchObject({
      code: "INVALID_ARGS",
      data: { delivery: "not_sent" },
    });
  }
});

it.each([
  ["--fingers=2", "gesture", "@12", inline],
  ["gesture", "--fingers=2", "@12", inline],
])("identifies the gesture even when an option is invalid: %s %s", async (...args) => {
  const result = await runCli(args, { env: {} });
  expect(JSON.parse(result.stdout)).toMatchObject({
    command: "gesture",
    error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
  });
});

it("rejects nonnumeric script points, absent tracks, invalid refs and stray flags without reading stdin", async () => {
  const script = `
    const tracks = [[[0,1,2],[1,3,4]]]
    const errors = []
    for (const options of [{tracks,end:"stop"},{}, {tracks: "[]"}, {tracks, target: "0,0"}, {tracks, duration: 2},
      {tracks: [[[0,1,2],[1,NaN,2]]]}, {tracks: [[[0,1,2],[1,Infinity,2]]]},
      {tracks: new Array(1)}, {tracks: [[[0,1,2],, [2,3,4]]]}]) {
      try { await mobileuse.input.gesture(options) }
      catch (e) { errors.push([e.code, e.data.delivery]) }
    }
    await mobileuse.input.gesture({tracks: []}).catch(e => errors.push([e.code, e.data.delivery]))
    return errors`;
  const result = await runCli(["run", script], { env: {} });
  expect(JSON.parse(result.stdout).data).toEqual(Array(10).fill(["INVALID_ARGS", "not_sent"]));
  const failure = await runCli(["run", "await mobileuse.input.gesture({})"]);
  expect(JSON.parse(failure.stdout).error.data.commands).toEqual([
    { command: "gesture", status: "failed", code: "INVALID_ARGS", data: { delivery: "not_sent" } },
  ]);
});

it.skipIf(process.platform === "win32")(
  "only waits for stdin when the gesture needs it and shares the deadline",
  () => {
    const fifo = join(tmpdir(), randomUUID());
    execFileSync("mkfifo", [fifo]);
    const writer = openSync(fifo, constants.O_RDWR);
    try {
      const run = (...args: string[]) => {
        const result = spawnSync(
          process.execPath,
          [join(import.meta.dirname, "bin.ts"), "gesture", ...args, "--timeout", "100ms"],
          { encoding: "utf8", timeout: 5000, stdio: [writer, "pipe", "pipe"] },
        );
        expect(result.error).toBeUndefined();
        return JSON.parse(result.stdout);
      };
      expect(run("--help").data.commands).toContain(
        "gesture [@ref] <tracks> [--end up|cancel] [--format text|json]",
      );
      for (const args of [["@0"], ["--distance", "2"], ["@12", "[]"], ["@12", "bad"]]) {
        expect(run(...args).error.code).toBe("INVALID_ARGS");
      }
      expect(run("@12").error).toMatchObject({ code: "TIMEOUT", data: { delivery: "not_sent" } });
    } finally {
      closeSync(writer);
      unlinkSync(fifo);
    }
  },
);
