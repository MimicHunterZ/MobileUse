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

const applicationDirectory = "/Containers/Bundle/Application/";
const runningBoard =
  "/System/Library/PrivateFrameworks/RunningBoardServices.framework/RunningBoardServices";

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
  return paths;
}

// log show can report the path of a different bundle built from the same Mach-O.
export async function applicationSuffixes(
  paths: Map<string, string>,
  apps: string[],
  signal: AbortSignal,
) {
  const selected = new Set(
    [...paths].filter(([, app]) => apps.includes(app)).map(([path]) => path),
  );
  const installed = [...paths.keys()].filter((path) => path.includes(applicationDirectory));
  if ([...selected].some((path) => path.includes(applicationDirectory))) {
    const ids = await output("xcrun", ["dwarfdump", "--uuid", ...installed], signal).catch(
      (error) => {
        signal.throwIfAborted();
        if (error.code === 1 && installed.some((path) => error.stderr.includes(path)))
          return error.stdout as string;
        throw error;
      },
    );
    const images = new Map<string, string[]>();
    for (const line of ids.split("\n")) {
      const [, uuid, path] = /^UUID: ([\dA-Fa-f-]+) \([^)]+\) (.+)$/.exec(line) ?? [];
      if (!uuid || !path || !paths.has(path)) continue;
      const group = images.get(uuid) ?? [];
      group.push(path);
      images.set(uuid, group);
    }
    for (const group of images.values()) {
      if (!group.some((path) => selected.has(path))) continue;
      for (const path of group) selected.add(path);
    }
  }
  return [...new Set([...selected].map(executableSuffix))];
}

function decode(line: string) {
  if (!line || line.startsWith("Filtering the log data")) return;
  const {
    eventType,
    processID: pid,
    threadID: tid,
    userID: uid,
    timestamp,
    processImagePath: path,
    processImageUUID: uuid,
    bootUUID: boot,
    machTimestamp: at,
    formatString,
    senderImagePath: sender,
    messageType: nativeLevel,
    eventMessage: message,
    subsystem,
    category,
  }: Record<string, unknown> = JSON.parse(line);
  if (eventType !== "logEvent") return;
  if (typeof timestamp !== "string" || typeof message !== "string")
    throw new Error("Invalid iOS log event");
  const image = typeof path === "string" ? path : undefined;
  const level = typeof nativeLevel === "string" && levels.get(nativeLevel);
  const time = new Date(timestamp.replace(" ", "T")).toISOString();
  const fraction = /\.(\d+)/.exec(timestamp)?.[1];
  const record: LogRecord = {
    source: "oslog",
    timestamp: fraction ? `${time.slice(0, 19)}.${fraction}Z` : time,
    message,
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
  let identity: string | null | undefined;
  if (
    sender === runningBoard &&
    subsystem === "com.apple.runningboard" &&
    category === "connection"
  ) {
    if (formatString === "Initializing connection") identity = null;
    if (formatString === "Identity resolved as %{public}@") {
      const matched =
        /^Identity resolved as (?:application<([\w.-]+)>|app<([\w.-]+)\(\(null\)\)>)$/.exec(
          message,
        );
      identity = matched?.[1] ?? matched?.[2] ?? null;
    }
  }
  return { record, image, uuid, boot, at, identity };
}

function events(lines: string[]) {
  const batch = [];
  for (const line of lines) {
    const event = decode(line);
    if (event) batch.push(event);
  }
  return batch;
}

type Event = ReturnType<typeof events>[number];

function historyOwners() {
  const owners = new Map<number, { boot: string; uuid: string; at: number; app: string }>();
  return ({ record: { pid }, boot, uuid, at, identity }: Event) => {
    if (
      !pid ||
      typeof boot !== "string" ||
      !boot ||
      typeof uuid !== "string" ||
      !uuid ||
      typeof at !== "number"
    )
      return;
    const previous = owners.get(pid);
    if (previous?.boot === boot && previous.at > at) return;
    if (identity) owners.set(pid, { boot, uuid, at, app: identity });
    else if (identity === null || previous?.boot !== boot || previous.uuid !== uuid)
      owners.delete(pid);
    return owners.get(pid)?.app;
  };
}

function records(
  batch: Event[],
  paths: Map<string, string>,
  history: ReturnType<typeof historyOwners> | undefined,
) {
  return batch.map((event) => {
    const { record, image } = event;
    if (!image) return record;
    const app = history && image.includes(applicationDirectory) ? history(event) : paths.get(image);
    if (app) record.app = app;
    return record;
  });
}

async function follow(
  device: string,
  paths: Map<string, string>,
  query: LogQuery,
  since: number | undefined,
) {
  const { signal, launch } = query;
  const executable = launch && [...paths].find(([, app]) => app === launch)?.[0];
  if (launch) {
    if (!executable)
      throw new RpcProtocolError("NOT_FOUND", "Simulator application not found", { app: launch });
    await assertStopped(device, launch, signal);
  }
  const subscribed = Promise.withResolvers<void>();
  const installed = `processImagePath CONTAINS "${applicationDirectory}"`;
  const checked = new Set<string>();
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
      const batch = events(lines);
      if (!ready) {
        observed ||= batch.length > 0;
        if (opened === sources.length && observed) {
          ready = true;
          await query.ready();
          subscribed.resolve();
        }
        continue;
      }
      if (predicate === installed) {
        const count = checked.size;
        for (const { record, image, uuid } of batch) {
          if (image && !paths.has(image)) checked.add(`${record.pid}\0${image}\0${uuid}`);
        }
        if (checked.size !== count) paths = await installedApps(device, signal);
      }
      await query.send(records(batch, paths, undefined), since);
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

function byPid(pids: number[]) {
  return `(${pids.map((pid) => `processID == ${pid}`).join(" OR ")})`;
}

async function* show(device: string, signal: AbortSignal, clauses: string[], window: string[]) {
  const args = [
    "simctl",
    "spawn",
    device,
    "log",
    "show",
    "--style",
    "ndjson",
    "--info",
    "--debug",
    "--predicate",
    ['type == "logEvent"', ...clauses].join(" AND "),
    ...window,
  ];
  for await (const lines of lineBatches(readChunks("xcrun", args, signal))) yield events(lines);
}

export async function iosLogs(device: IosDevice, query: LogQuery) {
  const { params, signal } = query;
  const since = params.sinceMs === undefined ? undefined : Date.now() - params.sinceMs;
  const paths = await installedApps(device.id, signal);
  if (params.follow) return follow(device.id, paths, query, since);
  const clauses = [];
  // On iOS 16, resolving the process name before a PID match scans the whole archive.
  if (params.pid) clauses.push(byPid(params.pid));
  else if (params.process || params.app) {
    const suffixes = params.app
      ? await applicationSuffixes(paths, params.app, signal)
      : params.process;
    if (!suffixes?.length) return;
    const predicates = suffixes.map(
      (suffix) => `processImagePath ENDSWITH ${JSON.stringify(suffix)}`,
    );
    clauses.push(`(${predicates.join(" OR ")})`);
  }
  const start = since !== undefined && since > 0 ? `@${Math.floor(since / 1000)}` : undefined;
  const history = historyOwners();
  const checked = new Set<number>();
  for await (const batch of show(device.id, signal, clauses, start ? ["--start", start] : [])) {
    if (start) {
      // A time window can begin after the app's RunningBoard handshake.
      const missing = new Set<number>();
      for (const { record, image, identity } of batch) {
        const { pid } = record;
        if (!pid || !image?.includes(applicationDirectory)) continue;
        if (identity !== undefined) {
          checked.add(pid);
          missing.delete(pid);
        } else if (!checked.has(pid) && query.matchesWithoutApp(record, since)) {
          checked.add(pid);
          missing.add(pid);
        }
      }
      if (missing.size) {
        const earlier = show(device.id, signal, [byPid([...missing])], ["--end", start]);
        for await (const rows of earlier) {
          for (const row of rows) history(row);
        }
      }
    }
    await query.send(records(batch, paths, history), since);
  }
}
