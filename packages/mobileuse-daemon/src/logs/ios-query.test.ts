import { once } from "node:events";
import type { LogPayload, LogsParams } from "@mimichunterz/mobileuse-protocol";
import { beforeEach, expect, it, vi } from "vitest";
import { assertStopped, launchConsole } from "./ios-console.ts";
import { output, readChunks } from "./platform.ts";
import { readLogs } from "./query.ts";

vi.mock(import("./platform.ts"), async (original) => ({
  ...(await original()),
  output: vi.fn(),
  readChunks: vi.fn(),
}));
vi.mock(import("./ios-console.ts"), () => ({
  assertStopped: vi.fn(),
  launchConsole: vi.fn(),
}));

const directory = "/data/Containers/Bundle/Application/new/Shop.app";
const appFilter = 'processImagePath CONTAINS "/Containers/Bundle/Application/"';
const prefix = ["simctl", "spawn", "ios", "log"];
const timestamp = new Date().toISOString();
const runningBoard =
  "/System/Library/PrivateFrameworks/RunningBoardServices.framework/RunningBoardServices";

function event(message: string, fields = {}) {
  return Buffer.from(
    `${JSON.stringify({
      eventType: "logEvent",
      timestamp,
      eventMessage: message,
      processID: 42,
      processImagePath: `${directory}/Shop`,
      processImageUUID: "old",
      bootUUID: "boot",
      machTimestamp: 10,
      ...fields,
    })}\n`,
  );
}

function query(options: Partial<LogsParams>, receive: (payload: LogPayload) => boolean) {
  const signal = new AbortController().signal;
  return readLogs(
    { platform: "ios", id: "ios", model: "sim", osVersion: "16", state: "online" },
    { deadlineMs: Date.now() + 3000, ...options },
    signal,
    signal,
    async (payload) => receive(payload),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(output).mockResolvedValue(
    JSON.stringify({ "com.shop": { Path: directory, CFBundleExecutable: "Shop" } }),
  );
});

it("reads an earlier identity only for matching records and drops it on PID reuse", async () => {
  vi.mocked(readChunks).mockImplementation(async function* (_, args, _signal, onExit) {
    expect(onExit).toBeUndefined();
    expect(args.slice(0, 10)).toEqual([
      ...prefix,
      "show",
      "--style",
      "ndjson",
      "--info",
      "--debug",
      "--predicate",
    ]);
    if (args.includes("--end")) {
      expect(args[10]).toBe('type == "logEvent" AND (processID == 42)');
      yield event("Identity resolved as application<com.removed>", {
        senderImagePath: runningBoard,
        subsystem: "com.apple.runningboard",
        category: "connection",
        formatString: "Identity resolved as %{public}@",
        machTimestamp: 1,
      });
      return;
    }
    expect(args[10]).toBe(`type == "logEvent" AND (${appFilter})`);
    expect(args[11]).toBe("--start");
    yield Buffer.from("Filtering the log data\n");
    const kept = event("选中记录");
    const split = kept.indexOf("选") + 1;
    yield kept.subarray(0, split);
    yield Buffer.concat([
      kept.subarray(split),
      event("选中记录", { processImageUUID: "new", machTimestamp: 11 }),
      event("unrelated", { processID: 43 }),
    ]);
  });
  const packets: LogPayload[] = [];
  await query({ sinceMs: 60000, app: ["com.removed"], text: ["选中"] }, (payload) => {
    packets.push(payload);
    return true;
  });
  expect(packets).toEqual([
    {
      records: [
        {
          source: "oslog",
          app: "com.removed",
          message: "选中记录",
          process: "Shop",
          pid: 42,
          timestamp,
        },
      ],
    },
  ]);
  expect(readChunks).toHaveBeenCalledTimes(2);
  const [recent, earlier] = vi.mocked(readChunks).mock.calls;
  expect(earlier?.[1].at(-1)).toBe(recent?.[1].at(-1));
});

it.each([true, false])(
  "requires both streams and a positive ready acknowledgement before launch (%s)",
  async (accept) => {
    const seen: string[] = [];
    const opened = Promise.withResolvers<void>();
    const launched = Promise.withResolvers<void>();
    vi.mocked(launchConsole).mockImplementation(async (_, app, path, query) => {
      query.checkActive();
      expect(app).toBe("com.shop");
      expect(path).toBe(`${directory}/Shop`);
      seen.push("launch");
      launched.resolve();
    });
    vi.mocked(readChunks).mockImplementation(async function* (_, args, signal, onExit) {
      expect(onExit).toBeTypeOf("function");
      expect(args.slice(0, 10)).toEqual([
        ...prefix,
        "stream",
        "--style",
        "ndjson",
        "--level",
        "debug",
        "--predicate",
      ]);
      const system = args[10] === `type == "logEvent" AND NOT (${appFilter})`;
      if (system) {
        await opened.promise;
        seen.push("system");
        yield event("handshake");
      } else {
        expect(args[10]).toBe(`type == "logEvent" AND ${appFilter}`);
        yield Buffer.from("Filtering the log data\n");
        seen.push("apps");
        opened.resolve();
        if (accept) {
          await launched.promise;
          yield event("after");
        }
      }
      if (!signal.aborted) await once(signal, "abort");
      signal.throwIfAborted();
    });
    await query({ follow: true, app: ["com.shop"], launch: true }, (packet) => {
      if ("ready" in packet) {
        seen.push("ready");
        return accept;
      }
      seen.push(...packet.records.map((record) => record.message));
      return false;
    });
    expect(assertStopped).toHaveBeenCalledOnce();
    expect(seen).toEqual(["apps", "system", "ready", ...(accept ? ["launch", "after"] : [])]);
  },
);
