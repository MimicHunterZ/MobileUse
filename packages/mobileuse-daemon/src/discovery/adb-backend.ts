import { type ChildProcess, execFile, fork } from "node:child_process";
import { extname } from "node:path";
import { promisify } from "node:util";
import { AdbInput } from "../input/adb-input.ts";
import type { InputBackend } from "../input/input-backend.ts";
import { openAndroidLogs } from "../logs/platform/android.ts";
import type { LogSink, LogStream } from "../logs/platform/types.ts";
import { type AdbFileOutput, streamAdbFile } from "./adb-file.ts";
import { AdbForwards } from "./adb-forwards.ts";
import {
  type AndroidDevice,
  type DeviceWatch,
  type DiscoveredSocket,
  type ForwardHandle,
  parseSocketPid,
  type TcpForwardHandle,
} from "./device.ts";

const execFileAsync = promisify(execFile);
type DeviceListener = (devices: AndroidDevice[]) => undefined;
type VersionCache = Map<string, Pick<AndroidDevice, "transportId" | "osVersion">>;

export type AdbExecutor = (
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  output?: AdbFileOutput,
) => Promise<{ stdout: string; stderr: string }>;

export interface DeviceDiscoveryBackend {
  readonly input?: InputBackend<AndroidDevice>;
  openLogs?(device: AndroidDevice, sink: LogSink): LogStream;
  /**
   * Streams the complete device list on every change (connect, disconnect, state change).
   * Publish synchronously in frame order, starting with the initial list.
   */
  watchDevices(onDevices: DeviceListener): DeviceWatch;
  listAppSockets(deviceId: string): Promise<DiscoveredSocket[]>;
  openForward(deviceId: string, socketName: string): Promise<ForwardHandle>;
  openTcpForward?(deviceId: string, remotePort: number): Promise<TcpForwardHandle>;
  runAdb?: AdbExecutor;
  drainForwards(): Promise<void>;
}

// /proc/net/unix has seven columns before the optional path, which may itself contain spaces.
const ABSTRACT_SOCKET_RE = /^(?:\S+[ \t]+){7}@(\S+)$/gm;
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

  constructor(adbPath: string, home: string) {
    this.adbPath = adbPath;
    this.forwards = new AdbForwards(home, this.runAdb.bind(this));
    this.input = new AdbInput(adbPath);
  }

  /** Runs `adb track-devices -l` for the daemon's lifetime, restarting it with backoff if it exits. */
  public watchDevices(onDevices: DeviceListener): DeviceWatch {
    this.forwards.recover();
    const versions: VersionCache = new Map();
    let closed = false;
    let child: ChildProcess | undefined;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    let backoffMs = TRACK_RESTART_MIN_MS;
    // Frames are enriched asynchronously; chaining keeps callbacks in arrival order.
    let chain = Promise.resolve();

    const emit = (payload: string) => {
      chain = chain
        .then(async () => {
          if (closed) return;
          const devices = await this.withOsVersions(parseDeviceLines(payload), versions);
          if (!closed) return onDevices(devices);
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          process.stderr.write(`mobileuse-daemon failed to publish Android devices: ${message}\n`);
        });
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

  private async withOsVersions(
    list: Omit<AndroidDevice, "osVersion">[],
    versions: VersionCache,
  ): Promise<AndroidDevice[]> {
    const devices: AndroidDevice[] = [];
    for (const dev of list) {
      const cached = versions.get(dev.id);
      let osVersion = "";
      if (dev.state === "online") {
        osVersion =
          cached?.transportId === dev.transportId
            ? cached.osVersion
            : await this.readOsVersion(dev.transportId);
      }
      devices.push({ ...dev, osVersion });
    }
    versions.clear();
    for (const { id, transportId, osVersion } of devices) {
      if (osVersion) versions.set(id, { transportId, osVersion });
    }
    return devices;
  }

  private async readOsVersion(transportId: string): Promise<string> {
    try {
      const prop = await this.runAdb(
        ["-t", transportId, "shell", "getprop", "ro.build.version.release"],
        3000,
      );
      return prop.stdout.trim();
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
      for (const match of stdout.matchAll(ABSTRACT_SOCKET_RE)) {
        const socketName = match[1];
        if (!socketName || seen.has(socketName)) continue;
        const pid = parseSocketPid(socketName);
        if (pid !== undefined) seen.set(socketName, { deviceId, socketName, pid });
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

  public openLogs(device: AndroidDevice, sink: LogSink): LogStream {
    return openAndroidLogs(device, this.adbPath, this.runAdb.bind(this), sink);
  }

  public runAdb(
    args: string[],
    timeoutMs: number,
    signal?: AbortSignal,
    output?: AdbFileOutput,
  ): Promise<{ stdout: string; stderr: string }> {
    if (output) return streamAdbFile(this.adbPath, args, timeoutMs, signal, output);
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
