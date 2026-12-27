import { basename, dirname, join } from "node:path";
import type { LogLevel, LogRecord } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { IosDevice } from "../discovery/device.ts";
import { assertStopped, launchConsole } from "./ios-console.ts";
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

function executableSuffix(path: string) {
  return `/${basename(dirname(path))}/${basename(path)}`;
}

async function installedApps(device: string, signal: AbortSignal) {
  const plist = await output("xcrun", ["simctl", "listapps", device], signal);
  const json = await output("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], signal, plist);
  const apps: Record<string, { Path?: string; CFBundleExecutable?: string }> = JSON.parse(json);
  const paths = new Map<string, string>();
  for (const [app, { Path, CFBundleExecutable }] of Object.entries(apps)) {
    if (Path && CFBundleExecutable) paths.set(join(Path, CFBundleExecutable), app);
  }
  // log show can keep the previous installation path for an unchanged Mach-O image.
  const images = new Map<string, string | null>();
  const installed = [...paths.keys()].filter((path) =>
    path.includes("/Containers/Bundle/Application/"),
  );
  if (installed.length) {
    const ids = await output("xcrun", ["dwarfdump", "--uuid", ...installed], signal);
    for (const line of ids.split("\n")) {
      const [, uuid, path] = /^UUID: ([\dA-Fa-f-]+) \([^)]+\) (.+)$/.exec(line) ?? [];
      if (!uuid || !path) continue;
      const app = paths.get(path);
      if (!app) continue;
      const key = `${uuid.toUpperCase()}${executableSuffix(path)}`;
      const previous = images.get(key);
      images.set(key, previous === undefined || previous === app ? app : null);
    }
  }
  function identify(path: string, uuid: unknown) {
    const exact = paths.get(path);
    if (exact || typeof uuid !== "string" || !path.includes("/Containers/Bundle/Application/"))
      return exact;
    return images.get(`${uuid.toUpperCase()}${executableSuffix(path)}`) ?? undefined;
  }
  return { paths, identify };
}

type Bundles = Awaited<ReturnType<typeof installedApps>>;

function decode(line: string, bundles: Bundles): LogRecord | undefined {
  if (!line || line.startsWith("Filtering the log data")) return;
  const {
    eventType,
    processID: pid,
    threadID: tid,
    userID: uid,
    timestamp,
    processImagePath: path,
    processImageUUID: uuid,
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
  const app = image && bundles.identify(image, uuid);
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

function events(lines: string[], bundles: Bundles) {
  const records: LogRecord[] = [];
  for (const line of lines) {
    const record = decode(line, bundles);
    if (record) records.push(record);
  }
  return records;
}

async function follow(
  device: string,
  bundles: Bundles,
  query: LogQuery,
  since: number | undefined,
) {
  const { signal, launch } = query;
  const executable = launch && [...bundles.paths].find(([, app]) => app === launch)?.[0];
  if (launch) {
    if (!executable)
      throw new RpcProtocolError("NOT_FOUND", "Simulator application not found", { app: launch });
    await assertStopped(device, launch, signal);
  }
  const subscribed = Promise.withResolvers<void>();
  const installed = 'processImagePath CONTAINS "/Containers/Bundle/Application/"';
  const sources = [installed, `NOT (${installed})`];
  let opened = 0;
  let observed = false;
  let ready = false;
  async function read(predicate: string) {
    const args = [
      "simctl",
      "spawn",
      device,
      "log",
      "stream",
      "--style",
      "ndjson",
      "--level",
      "debug",
      "--predicate",
      `type == "logEvent" AND ${predicate}`,
    ];
    let first = true;
    for await (const lines of lineBatches(readChunks("xcrun", args, signal, query.abort))) {
      if (first) {
        first = false;
        opened++;
      }
      const records = events(lines, bundles);
      if (!ready) {
        observed ||= records.length > 0;
        if (opened === sources.length && observed) {
          ready = true;
          await query.ready();
          subscribed.resolve();
        }
        continue;
      }
      await query.send(records, since);
    }
    throw new RpcProtocolError("DISCONNECTED", "Simulator log stream ended");
  }
  const streams = sources.map(read);
  if (launch && executable)
    streams.push(subscribed.promise.then(() => launchConsole(device, launch, executable, query)));
  try {
    await Promise.all(streams);
  } catch (error) {
    query.abort(error instanceof Error ? error : new Error(String(error)));
    subscribed.resolve();
    await Promise.allSettled(streams);
    throw error;
  }
}

export async function iosLogs(device: IosDevice, query: LogQuery) {
  const { params, signal } = query;
  const since = params.sinceMs === undefined ? undefined : Date.now() - params.sinceMs;
  const bundles = await installedApps(device.id, signal);
  if (params.follow) return follow(device.id, bundles, query, since);
  const clauses = ['type == "logEvent"'];
  // On iOS 16, resolving the process name before a PID match scans the whole archive.
  if (params.pid) clauses.push(`(${params.pid.map((pid) => `processID == ${pid}`).join(" OR ")})`);
  else if (params.app) {
    const paths = [...bundles.paths]
      .filter(([, app]) => params.app?.includes(app))
      .map(([path]) => `processImagePath ENDSWITH ${JSON.stringify(executableSuffix(path))}`);
    if (!paths.length) return;
    clauses.push(`(${paths.join(" OR ")})`);
  }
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
    await query.send(events(lines, bundles), since);
  }
}
