import { expect, it } from "vitest";
import { androidProcess, decodeAndroid } from "./android.ts";
import { decodeIos, iosSystemProcess } from "./ios.ts";
import type { LogAdapter, LogIdentity, PlatformLog } from "./types.ts";

function collect(decode: LogAdapter["decode"], ...chunks: Buffer[]) {
  const records: PlatformLog[] = [];
  const losses: string[] = [];
  const damaged: (LogIdentity | undefined)[] = [];
  const reader = decode(
    (record) => records.push(record),
    (reason, identity) => {
      losses.push(reason);
      damaged.push(identity);
    },
  );
  for (const chunk of chunks) reader.push(chunk);
  reader.finish();
  return { records, losses, damaged };
}

const tapFrame = Buffer.from(
  "14001c00d1080000d10800007e772f6b069a7303000000004e27000004546170436173650063616c6c2073706c697400",
  "hex",
);

it("preserves logcat identities and nanoseconds across header and payload splits", () => {
  const crash = Buffer.from(tapFrame);
  crash.writeUInt32LE(4, 20);
  crash[28] = 7;
  const message = Buffer.from("异常\nstack ");
  const frame = Buffer.concat([crash.subarray(0, 37), message]);
  frame.writeUInt16LE(frame.length - 28, 0);
  const bytes = Buffer.concat([tapFrame, frame]);
  for (let n = 0; n <= bytes.length; n++) {
    const { records, losses } = collect(decodeAndroid, bytes.subarray(0, n), bytes.subarray(n));
    expect(losses).toEqual([]);
    expect(records).toEqual([
      {
        pid: 2257,
        uid: 10062,
        tid: 2257,
        deviceTime: "1798272894.057907718",
        buffer: "main",
        tag: "TapCase",
        level: "info",
        nativeLevel: "I",
        message: "call split",
      },
      expect.objectContaining({
        buffer: "crash",
        message: message.toString(),
        nativeLevel: "F",
        level: "fatal",
      }),
    ]);
  }
});

it("keeps frame boundaries after malformed data and reports a partial final frame", () => {
  const badTag = Buffer.from(tapFrame);
  badTag.fill(65, 29);
  const badEncoding = Buffer.from(tapFrame);
  badEncoding[37] = 0xff;
  const many = Buffer.concat(Array.from({ length: 3000 }, () => tapFrame));
  const { records, losses, damaged } = collect(
    decodeAndroid,
    Buffer.concat([badTag, badEncoding, many, tapFrame.subarray(0, 16)]),
  );
  expect(losses).toEqual([
    expect.stringContaining("Invalid Android"),
    expect.stringContaining("UTF-8"),
    expect.stringContaining("Incomplete"),
  ]);
  const identity = { pid: 2257, uid: 10062 };
  expect(damaged).toEqual([identity, identity, undefined]);
  expect(collect(decodeAndroid, tapFrame.subarray(0, 31)).damaged).toEqual([identity]);
  expect(records).toHaveLength(3001);
  expect(records.at(-1)?.message).toBe("call split");
  const old = Buffer.from(tapFrame);
  old.writeUInt16LE(24, 2);
  expect(() => collect(decodeAndroid, old)).toThrow("Unsupported logcat header");
});

it("rejects Android PID reuse between process and UID reads", () => {
  const stat =
    "2257 (foo ) bar) S 1210 1210 0 0 -1 1077936448 5828 0 84 0 2 1 0 0 20 0 14 0 2593 1305018368";
  const status = "Name:\tfoo ) bar\nPid:\t2257\nUid:\t10062\t10062\t10062\t10062";
  const snapshot = (last: string) => [stat, status, last].join("\n");
  expect(androidProcess(snapshot(stat))).toEqual({ pid: 2257, uid: 10062, name: "foo ) bar" });
  expect(androidProcess(snapshot(stat.replace("2593", "2594")))).toBeUndefined();
  expect(androidProcess(snapshot(stat.replace("2257", "2258")))).toBeUndefined();
  expect(androidProcess(snapshot(""))).toBeUndefined();
});

const logEvent = {
  eventType: "logEvent",
  processID: 789,
  processImagePath: "/sim/Example.app/Host",
  senderImagePath: "/sim/Example.app/Frameworks/Runtime.framework/Runtime",
  messageType: "Fault",
  category: "Checkout",
  subsystem: "com.example",
  timestamp: "2026-12-26 16:13:10.225241+0800",
  eventMessage: "日志 🧭\nstack",
  threadID: 123,
};

it("uses the iOS executable even for dynamic library events and preserves split UTF-8", () => {
  const content = Buffer.from(
    `Filtering the log data using "type == 1024 OR type == 1792"\n${JSON.stringify(logEvent)}\n{"count":1,"finished":1}\n`,
  );
  const { records, losses } = collect(
    decodeIos,
    ...Array.from(content, (byte) => Buffer.from([byte])),
  );
  expect(losses).toEqual([]);
  expect(records).toEqual([
    {
      pid: 789,
      tid: 123,
      path: logEvent.processImagePath,
      process: "Host",
      deviceTime: logEvent.timestamp,
      level: "fatal",
      nativeLevel: "Fault",
      tag: "Checkout",
      category: "Checkout",
      subsystem: "com.example",
      message: logEvent.eventMessage,
    },
  ]);
});

it("reports simulator losses and damaged lines while decoding subsequent complete records", () => {
  const { records, losses } = collect(
    decodeIos,
    Buffer.from('{"eventType":"lossEvent"}\n'),
    Buffer.from([0xff]),
    Buffer.from("discarded\n"),
    Buffer.from(`${JSON.stringify(logEvent)}\n{"eventType":`),
  );
  expect(records).toHaveLength(1);
  expect(losses).toEqual([
    expect.stringContaining("lost events"),
    expect.stringContaining("UTF-8"),
    expect.stringContaining("Malformed"),
  ]);
});

it("scopes simulator loss reports to a known executable while preserving unscoped losses", () => {
  const targeted = { ...logEvent, eventType: "lossEvent" };
  const invalid = { ...logEvent, messageType: null };
  const content = [targeted, invalid, { eventType: "lossEvent" }]
    .map((line) => JSON.stringify(line))
    .join("\n");
  const { records, damaged } = collect(decodeIos, Buffer.from(content));
  const identity = { pid: logEvent.processID, path: logEvent.processImagePath };
  expect(records).toEqual([]);
  expect(damaged).toEqual([identity, identity, undefined]);
});

it("recognizes runtime services without treating other simulator apps as system processes", () => {
  const root =
    "/Library/Developer/CoreSimulator/Volumes/iOS_23F77/Library/Developer/CoreSimulator/Profiles/Runtimes/iOS 26.5.simruntime/Contents/Resources/RuntimeRoot";
  expect(iosSystemProcess(`${root}/usr/libexec/locationd`)).toBe("locationd");
  expect(iosSystemProcess(`${root}/System/Library/CoreServices/SpringBoard.app/SpringBoard`)).toBe(
    "SpringBoard",
  );
  expect(iosSystemProcess(`${root}/Applications/Other.app/locationd`)).toBeUndefined();
  expect(iosSystemProcess("/sim/Other.app/usr/libexec/locationd")).toBeUndefined();
  expect(iosSystemProcess(undefined)).toBeUndefined();
});
