import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { IosDevice } from "../discovery/device.ts";
import { assertStopped, launchConsole } from "./ios-console.ts";
import {
  applicationDirectory,
  applicationPredicate,
  events,
  historyOwners,
  records,
} from "./ios-events.ts";
import { lineBatches, output, readChunks } from "./platform.ts";
import type { LogQuery } from "./query.ts";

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
  const checked = new Set<string>();
  const sources = [applicationPredicate, `NOT (${applicationPredicate})`];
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
    const chunks = readChunks("xcrun", args, signal, query.abort);
    for await (const lines of lineBatches(chunks, "ndjson")) {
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
      if (predicate === applicationPredicate) {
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

export function appHistoryPredicate(paths: Map<string, string>, apps: string[]) {
  // A historical process may belong to a removed or renamed application.
  const candidates = [applicationPredicate];
  for (const [path, app] of paths) {
    if (!path.includes(applicationDirectory) && apps.includes(app))
      candidates.push(`processImagePath == ${JSON.stringify(path)}`);
  }
  return `(${candidates.join(" OR ")})`;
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
  const chunks = readChunks("xcrun", args, signal);
  for await (const lines of lineBatches(chunks, "ndjson")) yield events(lines);
}

export async function iosLogs(device: IosDevice, query: LogQuery) {
  const { params, signal } = query;
  const since = params.sinceMs === undefined ? undefined : Date.now() - params.sinceMs;
  const paths = await installedApps(device.id, signal);
  if (params.follow) return follow(device.id, paths, query, since);
  const clauses = [];
  // On iOS 16, resolving the process name before a PID match scans the whole archive.
  if (params.pid) clauses.push(byPid(params.pid));
  else if (params.process) {
    const processes = params.process.map(
      (name) => `processImagePath ENDSWITH ${JSON.stringify(name)}`,
    );
    clauses.push(`(${processes.join(" OR ")})`);
  } else if (params.app) clauses.push(appHistoryPredicate(paths, params.app));
  const start = since !== undefined && since > 0 ? `@${Math.floor(since / 1000)}` : undefined;
  const history = historyOwners();
  const checked = new Set<number>();
  for await (const batch of show(device.id, signal, clauses, start ? ["--start", start] : [])) {
    if (start) {
      // A time window can begin after the app's RunningBoard handshake.
      const missing = new Set<number>();
      for (const { record, image, identityChange } of batch) {
        const { pid } = record;
        if (!pid || !image?.includes(applicationDirectory)) continue;
        if (identityChange) {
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
