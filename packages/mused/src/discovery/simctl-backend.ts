import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SimulatorInput } from "../input/simulator-input.ts";
import type { DiscoveredDevice } from "./device.ts";

const execFileAsync = promisify(execFile);
const XCRUN_TOOL_UNAVAILABLE = 72;

interface SimctlList {
  devicetypes: { identifier: string; name: string }[];
  runtimes: { identifier: string; platform: string; version: string }[];
  devices: Record<
    string,
    { udid: string; name: string; state: string; deviceTypeIdentifier: string }[]
  >;
}

export function parseSimulators(json: string): DiscoveredDevice[] {
  const { devicetypes, runtimes, devices }: SimctlList = JSON.parse(json);
  const models = new Map(devicetypes.map((type) => [type.identifier, type.name]));
  const result: DiscoveredDevice[] = [];
  for (const runtime of runtimes) {
    if (runtime.platform !== "iOS") continue;
    for (const device of devices[runtime.identifier] ?? []) {
      if (device.state !== "Booted") continue;
      result.push({
        id: device.udid,
        platform: "ios",
        model: models.get(device.deviceTypeIdentifier) ?? device.name,
        osVersion: runtime.version,
        state: "online",
      });
    }
  }
  return result;
}

export function parseRunningApps(listing: string): Map<number, string> {
  const apps = new Map<number, string>();
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+\S+\s+UIKitApplication:([^\s[]+)\[/.exec(line);
    if (match?.[2]) apps.set(Number(match[1]), match[2]);
  }
  return apps;
}

export class SimctlBackend {
  readonly input = new SimulatorInput();
  private readonly runningApps = new Map<string, Promise<Map<number, string>>>();

  public listRunningApps(udid: string): Promise<Map<number, string>> {
    const current = this.runningApps.get(udid);
    if (current) return current;
    const pending = execFileAsync("xcrun", ["simctl", "spawn", udid, "launchctl", "list"], {
      maxBuffer: Number.POSITIVE_INFINITY,
    })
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

  public async listDevices(): Promise<DiscoveredDevice[]> {
    try {
      const { stdout } = await execFileAsync("xcrun", ["simctl", "list", "--json"], {
        maxBuffer: Number.POSITIVE_INFINITY,
      });
      const devices = parseSimulators(stdout);
      this.input.retainDevices(devices);
      return devices;
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === XCRUN_TOOL_UNAVAILABLE)
      ) {
        return [];
      }
      throw error;
    }
  }
}
