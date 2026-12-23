import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SimulatorInput } from "../input/simulator-input.ts";
import type { IosDevice } from "./device.ts";

const execFileAsync = promisify(execFile);
const XCRUN_TOOL_UNAVAILABLE = 72;
const SCAN_OPTIONS = { maxBuffer: Number.POSITIVE_INFINITY };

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
  private readonly runningApps = new Map<string, Promise<RunningApps>>();

  public listRunningApps(udid: string): Promise<RunningApps> {
    const current = this.runningApps.get(udid);
    if (current) return current;
    const pending = execFileAsync(
      "xcrun",
      ["simctl", "spawn", udid, "launchctl", "list"],
      SCAN_OPTIONS,
    )
      .then(({ stdout }) => parseRunningApps(stdout))
      .finally(() => this.runningApps.delete(udid));
    this.runningApps.set(udid, pending);
    return pending;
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

  public async listDevices(): Promise<IosDevice[]> {
    const result = await execFileAsync("xcrun", ["simctl", "list", "--json"], SCAN_OPTIONS).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "ENOENT" || error.code === XCRUN_TOOL_UNAVAILABLE)
        ) {
          return undefined;
        }
        throw error;
      },
    );
    const devices = result ? parseSimulators(result.stdout) : [];
    this.input.retainDevices(devices);
    return devices;
  }
}
