import { basename, join } from "node:path";
import type { LogLevel, LogRecord } from "@mimichunterz/mobileuse-protocol";
import type { IosDevice } from "../discovery/device.ts";
import { lineBatches, output, readChunks } from "./platform.ts";
import type { LogQuery } from "./query.ts";

const levels = new Map<string, LogLevel>([
  ["Default", "info"],
  ["Release", "info"],
  ["Info", "info"],
  ["Debug", "debug"],
  ["Error", "error"],
  ["Fault", "fatal"],
]);

async function installedApps(device: string, signal: AbortSignal) {
  const plist = await output("xcrun", ["simctl", "listapps", device], signal);
  const json = await output("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], signal, plist);
  const apps: Record<string, { Path?: string; CFBundleExecutable?: string }> = JSON.parse(json);
  const bundles = new Map<string, string>();
  for (const [app, { Path, CFBundleExecutable }] of Object.entries(apps)) {
    if (Path && CFBundleExecutable) bundles.set(join(Path, CFBundleExecutable), app);
  }
  return bundles;
}

function decode(line: string, bundles: Map<string, string>): LogRecord | undefined {
  if (!line || line.startsWith("Filtering the log data")) return;
  const {
    eventType,
    processID: pid,
    threadID: tid,
    userID: uid,
    timestamp,
    processImagePath: path,
    senderImagePath: sender,
    messageType: nativeLevel,
    eventMessage: message,
    subsystem,
    category,
  }: Record<string, unknown> = JSON.parse(line);
  if (eventType !== "logEvent") return;
  if (typeof timestamp !== "string" || typeof message !== "string")
    throw new Error("Invalid iOS log event");
  const image = typeof path === "string" && path;
  const app = image && bundles.get(image);
  const level = typeof nativeLevel === "string" && levels.get(nativeLevel);
  const time = new Date(timestamp.replace(" ", "T")).toISOString();
  const fraction = /\.(\d+)/.exec(timestamp)?.[1];
  return {
    source: "oslog",
    timestamp: fraction ? `${time.slice(0, 19)}.${fraction}Z` : time,
    message,
    ...(app && { app }),
    ...(image && { process: basename(image) }),
    ...(typeof sender === "string" && sender && { library: basename(sender) }),
    ...(typeof pid === "number" && { pid }),
    ...(typeof tid === "number" && { tid }),
    ...(typeof uid === "number" && { uid }),
    ...(level && { level }),
    ...(typeof nativeLevel === "string" && nativeLevel && { nativeLevel }),
    ...(typeof subsystem === "string" && { subsystem }),
    ...(typeof category === "string" && { category, tag: category }),
  };
}

export async function iosLogs(device: IosDevice, query: LogQuery) {
  const { params, signal } = query;
  const since = params.sinceMs === undefined ? undefined : Date.now() - params.sinceMs;
  const bundles = await installedApps(device.id, signal);
  const clauses = ['type == "logEvent"'];
  if (params.app) {
    const paths = [...bundles]
      .filter(([, app]) => params.app?.includes(app))
      .map(([path]) => `processImagePath == ${JSON.stringify(path)}`);
    if (!paths.length) return;
    clauses.push(`(${paths.join(" OR ")})`);
  }
  if (params.pid) clauses.push(`(${params.pid.map((pid) => `processID == ${pid}`).join(" OR ")})`);
  const args = [
    "simctl",
    "spawn",
    device.id,
    "log",
    "show",
    "--style",
    "ndjson",
    "--info",
    "--debug",
    "--predicate",
    clauses.join(" AND "),
  ];
  if (since !== undefined && since > 0) args.push("--start", `@${Math.floor(since / 1000)}`);
  for await (const lines of lineBatches(readChunks("xcrun", args, signal))) {
    const records: LogRecord[] = [];
    for (const line of lines) {
      const record = decode(line, bundles);
      if (record) records.push(record);
    }
    await query.send(records, since);
  }
}
