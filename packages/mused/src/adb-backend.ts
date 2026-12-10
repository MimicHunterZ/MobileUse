import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Platform } from "@mimichunterz/mobileuse-protocol";

const execFileAsync = promisify(execFile);

export interface DiscoveredDevice {
  id: string;
  platform: Platform;
  model: string;
  osVersion: string;
  state: "online" | "offline" | "unauthorized";
}

export interface DiscoveredSocket {
  deviceId: string;
  socketName: string;
  pid: number;
}

export interface ForwardHandle {
  deviceId: string;
  socketName: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

export interface DeviceDiscoveryBackend {
  listDevices(): Promise<DiscoveredDevice[]>;
  listAppSockets(deviceId: string): Promise<DiscoveredSocket[]>;
  openForward(deviceId: string, socketName: string): Promise<ForwardHandle>;
  cleanupStaleForwards(): Promise<void>;
}

const MOBILEUSE_SOCKET_RE = /@(mobileuse_(\d+))\b/g;

export class AdbBackend implements DeviceDiscoveryBackend {
  private readonly adbPath: string;
  /** `ro.build.version.release` never changes while a device stays connected. */
  private readonly osVersionCache = new Map<string, string>();

  constructor(adbPath = "adb") {
    this.adbPath = adbPath;
  }

  /** Throws when adb itself fails so callers can tell "no devices" from "adb unavailable". */
  public async listDevices(): Promise<DiscoveredDevice[]> {
    const { stdout } = await this.execAdb(["devices", "-l"], 5000);

    const devices: DiscoveredDevice[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("List of devices") || line.startsWith("*")) {
        continue;
      }
      const parts = line.split(/\s+/);
      const id = parts[0];
      const rawState = parts[1];
      if (!id || !rawState) continue;

      const state: DiscoveredDevice["state"] =
        rawState === "device" ? "online" : rawState === "unauthorized" ? "unauthorized" : "offline";

      let model = id;
      for (const token of parts.slice(2)) {
        if (token.startsWith("model:")) {
          model = token.slice("model:".length).replaceAll("_", " ");
        }
      }

      let osVersion = "";
      if (state === "online") {
        osVersion = await this.readOsVersion(id);
      }

      devices.push({
        id,
        platform: "android",
        model,
        osVersion,
        state,
      });
    }

    const seenIds = new Set(devices.map((d) => d.id));
    for (const cachedId of this.osVersionCache.keys()) {
      if (!seenIds.has(cachedId)) this.osVersionCache.delete(cachedId);
    }
    return devices;
  }

  private async readOsVersion(deviceId: string): Promise<string> {
    const cached = this.osVersionCache.get(deviceId);
    if (cached !== undefined) return cached;
    try {
      const prop = await this.execAdb(
        ["-s", deviceId, "shell", "getprop", "ro.build.version.release"],
        3000,
      );
      const version = prop.stdout.trim();
      this.osVersionCache.set(deviceId, version);
      return version;
    } catch {
      return "";
    }
  }

  public async listAppSockets(deviceId: string): Promise<DiscoveredSocket[]> {
    try {
      const { stdout } = await this.execAdb(
        ["-s", deviceId, "shell", "cat", "/proc/net/unix"],
        4000,
      );
      const seen = new Map<string, DiscoveredSocket>();
      for (const match of stdout.matchAll(MOBILEUSE_SOCKET_RE)) {
        const socketName = match[1];
        const pidStr = match[2];
        if (!socketName || !pidStr) continue;
        const pid = Number.parseInt(pidStr, 10);
        if (!Number.isFinite(pid)) continue;
        if (!seen.has(socketName)) {
          seen.set(socketName, { deviceId, socketName, pid });
        }
      }
      return [...seen.values()];
    } catch {
      return [];
    }
  }

  public async openForward(deviceId: string, socketName: string): Promise<ForwardHandle> {
    const { stdout } = await this.execAdb(
      ["-s", deviceId, "forward", "tcp:0", `localabstract:${socketName}`],
      5000,
    );
    const port = Number.parseInt(stdout.trim(), 10);
    if (!Number.isFinite(port) || port <= 0) {
      throw new Error(`Unexpected adb forward port output: "${stdout.trim()}"`);
    }

    let closed = false;
    return {
      deviceId,
      socketName,
      host: "127.0.0.1",
      port,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await this.execAdb(["-s", deviceId, "forward", "--remove", `tcp:${port}`], 3000);
        } catch {
          // Device may already have disconnected
        }
      },
    };
  }

  /**
   * Precisely removes only `localabstract:mobileuse_*` forwards using `adb forward --list`.
   * Never uses `--remove-all` so unrelated developer forwards stay untouched.
   */
  public async cleanupStaleForwards(): Promise<void> {
    let stdout: string;
    try {
      const res = await this.execAdb(["forward", "--list"], 4000);
      stdout = res.stdout;
    } catch {
      return;
    }

    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const [serial, local, remote] = line.split(/\s+/);
      if (!serial || !local || !remote) continue;
      if (!remote.startsWith("localabstract:mobileuse_")) continue;
      try {
        await this.execAdb(["-s", serial, "forward", "--remove", local], 3000);
      } catch {
        // Ignore stale or already removed entry
      }
    }
  }

  private execAdb(args: string[], timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(this.adbPath, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
  }
}
