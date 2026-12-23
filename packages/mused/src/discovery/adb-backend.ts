import { type ChildProcess, execFile, fork } from "node:child_process";
import { extname } from "node:path";
import { promisify } from "node:util";
import { AdbInput } from "../input/adb-input.ts";
import type { InputBackend } from "../input/input-backend.ts";
import { AdbForwards, type TcpForwardHandle } from "./adb-forwards.ts";
import type { AndroidDevice, DeviceWatch, DiscoveredSocket, ForwardHandle } from "./device.ts";

const execFileAsync = promisify(execFile);

export interface DeviceDiscoveryBackend {
  readonly input?: InputBackend<AndroidDevice>;
  /**
   * Streams the complete device list on every change (connect, disconnect, state change).
   * The first callback carries the initial list.
   */
  watchDevices(onDevices: (devices: AndroidDevice[]) => void): DeviceWatch;
  listAppSockets(deviceId: string): Promise<DiscoveredSocket[]>;
  openForward(deviceId: string, socketName: string): Promise<ForwardHandle>;
  openTcpForward?(deviceId: string, remotePort: number): Promise<TcpForwardHandle>;
  runAdb?(
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr: string }>;
  drainForwards(): Promise<void>;
}

const MOBILEUSE_SOCKET_RE = /@(mobileuse_(\d+))\b/g;
const TRACK_RESTART_MIN_MS = 500;
const TRACK_RESTART_MAX_MS = 5000;

/** Parses one `adb devices -l` style listing (also the payload of a track-devices frame). */
export function parseDeviceLines(text: string): Omit<AndroidDevice, "osVersion">[] {
  const devices: Omit<AndroidDevice, "osVersion">[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    const id = parts[0];
    const rawState = parts[1];
    if (!id || !rawState) continue;
    // ADB appends the connection ID last. Omit malformed rows from this full listing
    // so a previous transport for the same serial cannot remain online.
    const transportId = /^transport_id:([1-9]\d{0,19})$/.exec(parts.at(-1) ?? "")?.[1];
    if (!transportId || parts.length < 3 || BigInt(transportId) > 0xffff_ffff_ffff_ffffn) continue;
    const state: AndroidDevice["state"] =
      rawState === "device" ? "online" : rawState === "unauthorized" ? "unauthorized" : "offline";
    let model = id;
    for (const token of parts.slice(2, -1)) {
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
  private readonly onPayload: (payload: string) => void;

  constructor(onPayload: (payload: string) => void) {
    this.onPayload = onPayload;
  }

  public push(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const header = this.buffer.toString("latin1", 0, 4);
      if (!/^[0-9a-fA-F]{4}$/.test(header)) {
        this.buffer = Buffer.alloc(0);
        this.onPayload("");
        return;
      }
      const length = Number.parseInt(header, 16);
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
  private readonly forwards: AdbForwards;
  /** `ro.build.version.release` never changes while a device stays connected. */
  private readonly osVersionCache = new Map<string, string>();

  constructor(adbPath: string, home: string) {
    this.adbPath = adbPath;
    this.forwards = new AdbForwards(home, this.runAdb.bind(this));
    this.input = new AdbInput(adbPath);
  }

  /** Runs `adb track-devices -l` for the daemon's lifetime, restarting it with backoff if it exits. */
  public watchDevices(onDevices: (devices: AndroidDevice[]) => void): DeviceWatch {
    this.forwards.recover();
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
      const watcher = new URL(`./adb-watch${extname(import.meta.filename)}`, import.meta.url);
      const proc = fork(watcher, [this.adbPath], {
        execArgv: [],
        stdio: ["ignore", "pipe", "ignore", "ipc"],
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
        emit("");
        restartTimer = setTimeout(launch, backoffMs);
        backoffMs = Math.min(backoffMs * 2, TRACK_RESTART_MAX_MS);
      };
      proc.once("error", onEnd);
      proc.once("close", onEnd);
    };

    launch();
    return {
      close: () => {
        closed = true;
        if (restartTimer) clearTimeout(restartTimer);
        if (child?.connected) child.disconnect();
        child = undefined;
      },
    };
  }

  private async withOsVersions(list: Omit<AndroidDevice, "osVersion">[]): Promise<AndroidDevice[]> {
    const devices: AndroidDevice[] = [];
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
      const prop = await this.runAdb(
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
      const { stdout } = await this.runAdb(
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

  public openForward(deviceId: string, socketName: string): Promise<ForwardHandle> {
    return this.forwards.open(deviceId, socketName);
  }

  public openTcpForward(deviceId: string, remotePort: number): Promise<TcpForwardHandle> {
    return this.forwards.openTcp(deviceId, remotePort);
  }

  public runAdb(
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr: string }> {
    return execFileAsync(this.adbPath, args, {
      timeout: timeoutMs,
      signal,
      maxBuffer: 16 * 1024 * 1024,
    }).catch((error) => {
      signal?.throwIfAborted();
      throw error;
    });
  }

  public drainForwards(): Promise<void> {
    return this.forwards.drain();
  }
}
