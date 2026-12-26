import { execFile } from "node:child_process";
import { addAbortListener } from "node:events";
import { promisify } from "node:util";
import { SimulatorInput } from "../input/simulator-input.ts";
import { openIosLogs } from "../logs/platform/ios.ts";
import type { LogSink, LogStream } from "../logs/platform/types.ts";
import type { IosDevice } from "./device.ts";
import { SharedTasks } from "./shared-task.ts";

const execFileAsync = promisify(execFile);
const XCRUN_TOOL_UNAVAILABLE = 72;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown, field: string): readonly Record<string, unknown>[] {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error(`Invalid simctl list: expected objects in ${field}`);
  }
  return value;
}

function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid simctl list: expected nonempty string for ${field}`);
  }
  return value;
}

export function parseSimulators(json: string): IosDevice[] {
  const data: unknown = JSON.parse(json);
  if (!isRecord(data)) throw new Error("Invalid simctl list: expected an object");
  const { devices, devicetypes, runtimes } = data;
  if (!isRecord(devices)) {
    throw new Error("Invalid simctl list: expected devices grouped by runtime");
  }
  const models = new Map<string, string>();
  for (const type of records(devicetypes, "devicetypes")) {
    models.set(requiredString(type, "identifier"), requiredString(type, "name"));
  }
  const result: IosDevice[] = [];
  for (const runtime of records(runtimes, "runtimes")) {
    if (requiredString(runtime, "platform") !== "iOS") continue;
    const id = requiredString(runtime, "identifier");
    if (!Object.hasOwn(devices, id)) continue;
    const osVersion = requiredString(runtime, "version");
    for (const device of records(devices[id], id)) {
      if (requiredString(device, "state") !== "Booted") continue;
      const type = requiredString(device, "deviceTypeIdentifier");
      result.push({
        id: requiredString(device, "udid"),
        platform: "ios",
        model: models.get(type) ?? requiredString(device, "name"),
        osVersion,
        state: "online",
      });
    }
  }
  return result;
}

type RunningApps = ReadonlyMap<number, string>;

export function parseRunningApps(listing: string): RunningApps {
  const apps = new Map<number, string>();
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+\S+\s+UIKitApplication:([^\s[]+)\[/.exec(line);
    if (match?.[2]) apps.set(Number(match[1]), match[2]);
  }
  return apps;
}

export class SimctlBackend {
  readonly input = new SimulatorInput();
  private readonly runningApps = new SharedTasks<string, RunningApps>();
  private readonly shutdown = new AbortController();
  private readonly children = new Set<Promise<void>>();

  public listRunningApps(udid: string, signal: AbortSignal): Promise<RunningApps> {
    return this.runningApps.run(udid, signal, async (active) => {
      const stdout = await this.scan(["simctl", "spawn", udid, "launchctl", "list"], active);
      return parseRunningApps(stdout);
    });
  }

  public async stop(): Promise<void> {
    this.shutdown.abort();
    await this.runningApps.stop();
    await Promise.all(this.children);
  }

  private async scan(args: string[], signal: AbortSignal): Promise<string> {
    const active = AbortSignal.any([signal, this.shutdown.signal]);
    active.throwIfAborted();
    const command = execFileAsync("xcrun", args, { maxBuffer: Number.POSITIVE_INFINITY });
    // execFile's signal can reject before exit and leave a tool that ignores SIGTERM alive.
    using _cancel = addAbortListener(active, () => command.child.kill("SIGKILL"));
    const closed = new Promise<void>((resolve) => {
      command.child.once("close", () => {
        this.children.delete(closed);
        resolve();
      });
    });
    this.children.add(closed);
    try {
      const { stdout } = await command;
      active.throwIfAborted();
      return stdout;
    } catch (error) {
      active.throwIfAborted();
      throw error;
    }
  }

  public openLogs(device: IosDevice, sink: LogSink): LogStream {
    return openIosLogs(device, this.getAppContainer.bind(this), sink);
  }

  public async getAppContainer(
    udid: string,
    bundleId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const { stdout } = await execFileAsync(
      "xcrun",
      ["simctl", "get_app_container", udid, bundleId, "app"],
      { signal },
    );
    return stdout.trim();
  }

  public async listDevices(signal: AbortSignal): Promise<IosDevice[]> {
    const stdout = await this.scan(["simctl", "list", "--json"], signal).catch((error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === XCRUN_TOOL_UNAVAILABLE)
      ) {
        return undefined;
      }
      throw error;
    });
    signal.throwIfAborted();
    return stdout === undefined ? [] : parseSimulators(stdout);
  }
}
