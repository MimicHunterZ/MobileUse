import { type ChildProcess, execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { Platform } from "@mimichunterz/mobileuse-protocol";
import { AdbInput } from "./adb-input.ts";
import type { InputBackend } from "./input-backend.ts";

const execFileAsync = promisify(execFile);

export interface DiscoveredDevice {
  id: string;
  platform: Platform;
  transportId?: string;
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

export interface DeviceWatch {
  close(): void;
}

export interface DeviceDiscoveryBackend {
  readonly input?: InputBackend;
  /**
   * Streams the complete device list on every change (connect, disconnect, state change).
   * The first callback carries the initial list.
   */
  watchDevices(onDevices: (devices: DiscoveredDevice[]) => void): DeviceWatch;
  listAppSockets(deviceId: string): Promise<DiscoveredSocket[]>;
  openForward(deviceId: string, socketName: string): Promise<ForwardHandle>;
  cleanupStaleForwards(): Promise<void>;
}

const MOBILEUSE_SOCKET_RE = /@(mobileuse_(\d+))\b/g;
const TRACK_RESTART_MIN_MS = 500;
const TRACK_RESTART_MAX_MS = 5000;

/** Parses one `adb devices -l` style listing (also the payload of a track-devices frame). */
export function parseDeviceLines(text: string): Omit<DiscoveredDevice, "osVersion">[] {
  const devices: Omit<DiscoveredDevice, "osVersion">[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    const id = parts[0];
    const rawState = parts[1];
    if (!id || !rawState) continue;
    const state: DiscoveredDevice["state"] =
      rawState === "device" ? "online" : rawState === "unauthorized" ? "unauthorized" : "offline";
    let model = id;
    let transportId: string | undefined;
    for (const token of parts.slice(2)) {
      if (/^transport_id:\d+$/.test(token)) transportId = token.slice("transport_id:".length);
      if (token.startsWith("model:")) model = token.slice("model:".length).replaceAll("_", " ");
    }
    devices.push({ id, platform: "android", model, state, transportId });
  }
  return devices;
}

/**
 * Splits the `adb track-devices` stream into payloads. Each frame is a 4-hex-digit byte length
 * followed by that many bytes of `adb devices` output; an empty payload means no devices.
 */
export class TrackDevicesParser {
  private buffer = Buffer.alloc(0);

  constructor(private readonly onPayload: (payload: string) => void) {}

  public push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = Number.parseInt(this.buffer.subarray(0, 4).toString("ascii"), 16);
      if (!Number.isFinite(length) || length < 0) {
        this.buffer = Buffer.alloc(0);
        return;
      }
      if (this.buffer.length < 4 + length) return;
      const payload = this.buffer.subarray(4, 4 + length).toString("utf8");
      this.buffer = this.buffer.subarray(4 + length);
      this.onPayload(payload);
    }
  }
}

export class AdbBackend implements DeviceDiscoveryBackend {
  public readonly input: AdbInput;
  private readonly adbPath: string;
  /** `ro.build.version.release` never changes while a device stays connected. */
  private readonly osVersionCache = new Map<string, string>();

  constructor(adbPath = "adb") {
    this.adbPath = adbPath;
    this.input = new AdbInput(adbPath);
  }

  /** Runs `adb track-devices -l` for the daemon's lifetime, restarting it with backoff if it exits. */
  public watchDevices(onDevices: (devices: DiscoveredDevice[]) => void): DeviceWatch {
    let closed = false;
    let child: ChildProcess | undefined;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    let backoffMs = TRACK_RESTART_MIN_MS;
    // Frames are enriched asynchronously; chaining keeps callbacks in arrival order.
    let chain = Promise.resolve();

    const emit = (payload: string) => {
      chain = chain
        .then(async () => {
          const devices = await this.withOsVersions(parseDeviceLines(payload));
          if (!closed) onDevices(devices);
        })
        .catch(() => undefined);
    };

    const launch = () => {
      if (closed) return;
      const parser = new TrackDevicesParser(emit);
      const proc = spawn(this.adbPath, ["track-devices", "-l"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      child = proc;
      proc.stdout?.on("data", (chunk: Buffer) => {
        backoffMs = TRACK_RESTART_MIN_MS;
        parser.push(chunk);
      });
      let ended = false;
      const onEnd = () => {
        if (ended) return;
        ended = true;
        if (child === proc) child = undefined;
        if (closed) return;
        restartTimer = setTimeout(launch, backoffMs);
        backoffMs = Math.min(backoffMs * 2, TRACK_RESTART_MAX_MS);
      };
      proc.once("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") emit("");
        onEnd();
      });
      proc.once("close", onEnd);
    };

    launch();
    return {
      close: () => {
        closed = true;
        if (restartTimer) clearTimeout(restartTimer);
        child?.kill();
        child = undefined;
      },
    };
  }

  private async withOsVersions(
    list: Omit<DiscoveredDevice, "osVersion">[],
  ): Promise<DiscoveredDevice[]> {
    const devices: DiscoveredDevice[] = [];
    for (const dev of list) {
      const osVersion = dev.state === "online" ? await this.readOsVersion(dev.id) : "";
      devices.push({ ...dev, osVersion });
    }
    const seenIds = new Set(list.map((d) => d.id));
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
