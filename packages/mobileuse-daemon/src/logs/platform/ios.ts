import { constants } from "node:buffer";
import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import type { LogLevel } from "@mimichunterz/mobileuse-protocol";
import type { IosDevice } from "../../discovery/device.ts";
import type { SimctlBackend } from "../../discovery/simctl-backend.ts";
import { openLogStream } from "./stream.ts";
import type { LogAdapter, LogDecoder, LogSink, LogStream } from "./types.ts";

const execute = promisify(execFile);
const levels = new Map<string, LogLevel>([
  ["Default", "info"],
  ["Release", "info"],
  ["Info", "info"],
  ["Debug", "debug"],
  ["Error", "error"],
  ["Fault", "fatal"],
]);

export const decodeIos: LogAdapter["decode"] = (emit, loss) => {
  function read(text: string) {
    if (!text || text.startsWith("Filtering the log data")) return;
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      loss("Malformed iOS log stream line");
      return;
    }
    if (!event || typeof event !== "object") {
      loss("Invalid iOS log stream event");
      return;
    }
    if ("finished" in event) return;
    if (!("eventType" in event)) {
      loss("Missing iOS log event type");
      return;
    }
    const {
      processID: pid,
      processImagePath: path,
      timestamp: deviceTime,
      messageType: nativeLevel,
      eventMessage: message,
      threadID,
      subsystem,
      category,
    } = event as Record<string, unknown>;
    const validPid = typeof pid === "number" && Number.isSafeInteger(pid) && pid >= 0;
    if (event.eventType === "lossEvent") {
      const identity = validPid && typeof path === "string" && path ? { pid, path } : undefined;
      loss("iOS log stream reported lost events", identity);
      return;
    }
    if (event.eventType !== "logEvent") return;
    if (!validPid) {
      loss("Invalid iOS process identifier");
      return;
    }
    const level = typeof nativeLevel === "string" && levels.get(nativeLevel);
    if (
      typeof deviceTime !== "string" ||
      !deviceTime ||
      typeof message !== "string" ||
      typeof nativeLevel !== "string" ||
      !level
    ) {
      loss("Invalid iOS log event", typeof path === "string" ? { pid, path } : { pid });
      return;
    }
    emit({
      pid,
      deviceTime,
      nativeLevel,
      level,
      message,
      ...(typeof path === "string" && path && { path, process: basename(path) }),
      ...(typeof category === "string" && { category, tag: category }),
      ...(typeof subsystem === "string" && { subsystem }),
      ...(typeof threadID === "number" &&
        Number.isSafeInteger(threadID) &&
        threadID >= 0 && { tid: threadID }),
    });
  }

  return utf8Lines(read, loss);
};

function utf8Lines(read: (line: string) => void, loss: (reason: string) => void): LogDecoder {
  let decoder = new TextDecoder("utf-8", { fatal: true });
  let parts: string[] = [];
  let length = 0;
  let invalid = false;
  function consume(bytes: Buffer, partial: boolean) {
    if (invalid) {
      invalid = partial;
      return;
    }
    let text: string;
    try {
      text = decoder.decode(bytes, { stream: partial });
      length += text.length;
      if (length > constants.MAX_STRING_LENGTH) throw new RangeError();
    } catch (error) {
      loss(
        error instanceof RangeError
          ? "iOS log line exceeds the Node string limit"
          : "Malformed UTF-8 in iOS log line",
      );
      decoder = new TextDecoder("utf-8", { fatal: true });
      parts = [];
      length = 0;
      invalid = partial;
      return;
    }
    if (partial) {
      parts.push(text);
      return;
    }
    if (parts.length) {
      parts.push(text);
      text = parts.join("");
      parts = [];
    }
    length = 0;
    read(text);
  }
  return {
    push(chunk) {
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        if (end < 0) return consume(chunk.subarray(start), true);
        consume(chunk.subarray(start, end), false);
        start = end + 1;
      }
    },
    finish() {
      if (parts.length) consume(Buffer.alloc(0), false);
    },
  };
}

const runtimeRoot =
  /^\/(?:Library\/Developer\/CoreSimulator\/|Applications\/Xcode[^/]*\.app\/Contents\/Developer\/).*\.simruntime\/Contents\/Resources\/RuntimeRoot/;
const systemPath =
  /^\/(?:usr\/(?:libexec|sbin)|System\/Library\/(?:CoreServices|PrivateFrameworks|Frameworks))\//;

export function iosSystemProcess(path: string | undefined): string | undefined {
  if (!path) return;
  const executable = path.replace(runtimeRoot, "");
  if (!systemPath.test(executable)) return;
  if (executable.includes(".app/") && !executable.endsWith("/SpringBoard.app/SpringBoard")) return;
  return basename(executable);
}

export function openIosLogs(
  device: IosDevice,
  getAppContainer: SimctlBackend["getAppContainer"],
  sink: LogSink,
): LogStream {
  return openLogStream(
    {
      platform: "ios",
      command: "xcrun",
      args: [
        "simctl",
        "spawn",
        device.id,
        "log",
        "stream",
        "--style",
        "ndjson",
        "--level",
        "debug",
        "--predicate",
        'type == "logEvent" OR type == "lossEvent"',
      ],
      decode: decodeIos,
      async identify({ appId, pid }, signal) {
        const [container, { stdout }] = await Promise.all([
          getAppContainer(device.id, appId, signal),
          execute("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], { signal }),
        ]);
        const path = stdout.trim();
        if (!container || !path || dirname(path) !== container)
          throw new Error(`Cannot verify simulator executable for ${appId}:${pid}`);
        return (record) => record.path === path;
      },
      systemProcess: (record) => iosSystemProcess(record.path),
    },
    sink,
  );
}
