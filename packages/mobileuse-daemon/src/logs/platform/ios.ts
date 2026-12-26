import { execFile } from "node:child_process";
import { basename, dirname } from "node:path";
import { promisify } from "node:util";
import type { LogLevel } from "@mimichunterz/mobileuse-protocol";
import type { IosDevice } from "../../discovery/device.ts";
import type { SimctlBackend } from "../../discovery/simctl-backend.ts";
import { consoleExecutable, launchConsole } from "./ios-console.ts";
import { utf8Lines } from "./ios-lines.ts";
import { openLogStream } from "./stream.ts";
import type { LogAdapter, LogCommand, LogSink, LogStream } from "./types.ts";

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
      senderImagePath: sender,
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
    const library = typeof sender === "string" && basename(sender);
    const redirected = library === "libLogRedirect.dylib" && subsystem === "com.apple.developer";
    emit({
      pid,
      ...(library && { library }),
      ...(redirected && (category === "stdout" || category === "stderr") && { stdio: category }),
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

  return utf8Lines(read, loss, undefined);
};

const runtimeRoot =
  /^\/(?:Library\/Developer\/CoreSimulator\/|Applications\/Xcode[^/]*\.app\/Contents\/Developer\/).*\.simruntime\/Contents\/Resources\/RuntimeRoot/;
const bridgeRoot =
  /^\/Library\/Developer\/PrivateFrameworks\/CoreSimulator\.framework\/Versions\/[^/]+\/Resources\/Platforms\/iphoneos(?=\/)/;
const systemPath =
  /^\/(?:s?bin|usr\/(?:libexec|s?bin)|System\/Library\/(?:CoreServices|PrivateFrameworks|Frameworks))\//;

export function iosSystemProcess(path: string | undefined): string | undefined {
  if (!path) return;
  const executable = path.replace(runtimeRoot, "").replace(bridgeRoot, "");
  if (!systemPath.test(executable)) return;
  if (executable.includes(".app/") && !executable.endsWith("/SpringBoard.app/SpringBoard")) return;
  return basename(executable);
}

export function openIosLogs(device: IosDevice, simulator: SimctlBackend, sink: LogSink): LogStream {
  const bundles = new Map<string, string>();
  // A busy simulator can drop app events in a device-wide stream before they reach the daemon.
  const installed = 'processImagePath CONTAINS "/Containers/Bundle/Application/"';
  const command = (predicate: string): LogCommand => ({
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
      predicate,
    ],
  });
  const stream = openLogStream(
    {
      ...command(`type == "logEvent" AND ${installed}`),
      decode(emit, loss) {
        return decodeIos((record) => {
          const appId = record.path && bundles.get(record.path);
          if (appId) record.appId = appId;
          emit(record);
        }, loss);
      },
      async identify({ appId, pid }, signal) {
        const [container, { stdout }] = await Promise.all([
          simulator.getAppContainer(device.id, appId, signal),
          execute("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="], { signal }),
        ]);
        const path = stdout.trim();
        if (!container || !path || dirname(path) !== container)
          throw new Error(`Cannot verify simulator executable for ${appId}:${pid}`);
        bundles.set(path, appId);
        return (record) => record.path === path;
      },
      systemProcess: (record) => iosSystemProcess(record.path),
    },
    sink,
    command(`type == "lossEvent" OR (type == "logEvent" AND NOT (${installed}))`),
  );
  return {
    ...stream,
    async launch(appId, consoleSink, signal) {
      const path = await consoleExecutable(device.id, appId, simulator, signal);
      bundles.set(path, appId);
      return launchConsole(
        { device: device.id, appId, path, subscription: stream.signal },
        consoleSink,
        signal,
      );
    },
  };
}
