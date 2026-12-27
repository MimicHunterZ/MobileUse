import { basename, dirname, join } from "node:path";
import type { LogLevel, LogRecord } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { IosDevice } from "../discovery/device.ts";
import { assertStopped, launchConsole } from "./ios-console.ts";
import { addOwner, lineBatches, output, readChunks } from "./platform.ts";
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
  const installed = new Map([...paths].filter(([path]) => path.includes(applicationDirectory)));
  const suffixes = new Map([...installed].map(([path, app]) => [app, executableSuffix(path)]));
  let images: Map<string, string | null> | undefined;
  // log show can reuse an old path even across bundles with the same Mach-O UUID.
  async function previousOwner(path: string, uuid: string) {
    if (!installed.size) return;
    images ??= await imageOwners(installed, signal);
    const app = images.get(uuid.toUpperCase());
    if (!app || suffixes.get(app) !== executableSuffix(path)) return;
    return app;
  }
  return { paths, previousOwner };
}

export async function imageOwners(paths: Map<string, string>, signal: AbortSignal) {
  const ids = await output("xcrun", ["dwarfdump", "--uuid", ...paths.keys()], signal).catch(
    (error) => {
      signal.throwIfAborted();
      // A reinstall can invalidate a candidate between listapps and dwarfdump.
      if (error.code === 1 && [...paths.keys()].some((path) => error.stderr.includes(path)))
        return "";
      throw error;
    },
  );
  const owners = new Map<string, string | null>();
  const found = new Set<string>();
  for (const line of ids.split("\n")) {
    const [, uuid, path] = /^UUID: ([\dA-Fa-f-]+) \([^)]+\) (.+)$/.exec(line) ?? [];
    if (!uuid || !path) continue;
    const app = paths.get(path);
    if (!app) continue;
    found.add(path);
    addOwner(owners, uuid.toUpperCase(), app);
  }
  if (found.size !== paths.size) owners.clear();
  return owners;
}

type Bundles = Awaited<ReturnType<typeof installedApps>>;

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
  return { record, image, uuid };
}

function events(lines: string[]) {
  const batch = [];
  for (const line of lines) {
    const event = decode(line);
    if (event) batch.push(event);
  }
  return batch;
}

async function records(batch: ReturnType<typeof events>, bundles: Bundles) {
  const rows: LogRecord[] = [];
  for (const { record, image, uuid } of batch) {
    rows.push(record);
    if (!image) continue;
    let app = bundles.paths.get(image);
    if (!app && typeof uuid === "string" && image.includes(applicationDirectory))
      app = await bundles.previousOwner(image, uuid);
    if (app) record.app = app;
  }
  return rows;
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
          if (image && !bundles.paths.has(image)) checked.add(`${record.pid}\0${image}\0${uuid}`);
        }
        if (checked.size !== count) bundles = await installedApps(device, signal);
      }
      await query.send(await records(batch, bundles), since);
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
  else if (params.app || params.process) {
    const suffixes = params.app
      ? [...bundles.paths]
          .filter(([, app]) => params.app?.includes(app))
          .map(([path]) => executableSuffix(path))
      : params.process;
    if (!suffixes?.length) return;
    const paths = suffixes.map((suffix) => `processImagePath ENDSWITH ${JSON.stringify(suffix)}`);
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
    await query.send(await records(events(lines), bundles), since);
  }
}
