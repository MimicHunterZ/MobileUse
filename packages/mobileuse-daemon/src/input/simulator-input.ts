import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DeviceKey, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { IosDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";

import type { GestureSubmission, InputBackend, SendKey } from "./input-backend.ts";
import type { InputScreen } from "./input-display.ts";
import type { InputSubmission } from "./input-execution.ts";
import type { PointGesture } from "./input-gesture.ts";
import { pointPlan, type TouchPlan } from "./touch-plan.ts";
import { TrackProgress } from "./track-progress.ts";
import type { PreparedTracks } from "./tracks.ts";

const exec = promisify(execFile);
// Immediate UP can leave SwiftUI Toggle unchanged. See docs/research/ui-input.md#ios-点击时长选择.
const tapDurationMs = 50;
const helper = fileURLToPath(new URL("./mobileuse-indigo", import.meta.url));

function unavailable() {
  return new RpcProtocolError("UNSUPPORTED", "Simulator HID service is not available");
}

function notSent(signal: AbortSignal, code: RpcProtocolError["code"], message: string) {
  const reason = signal.reason;
  if (reason instanceof RpcProtocolError) {
    return new RpcProtocolError(reason.code, reason.message, { delivery: "not_sent" });
  }
  return new RpcProtocolError(code, message, { delivery: "not_sent" });
}

async function simulatorLauncher(signal: AbortSignal) {
  const { stdout } = await exec("/usr/bin/xcode-select", ["-p"], { signal });
  signal.throwIfAborted();
  return (udid: string) => spawn(helper, [stdout.trim(), udid]);
}

export function receiveInputLine(
  progress: TrackProgress,
  line: string,
  stdin: NodeJS.WritableStream,
): boolean {
  if (line !== "ready") return progress.receive(line) === "terminal";
  progress.allowSecondTap();
  stdin.write("continue\n");
  return false;
}

// Input execution serializes requests for a UDID, including preparation and submission.
class SimulatorClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending:
    | {
        preparing: boolean;
        progress?: TrackProgress;
        resolve: (line: string) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  activeDeviceId: string | undefined;
  readonly exited: Promise<void>;
  readonly close: () => void;

  constructor(child: ChildProcessWithoutNullStreams, deviceId: string) {
    this.activeDeviceId = deviceId;
    this.child = child;
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      try {
        const progress = this.pending?.progress;
        if (progress && !receiveInputLine(progress, line, child.stdin)) return;
      } catch (error) {
        this.pending?.reject(error);
        this.close();
        return;
      }
      if (!this.pending) return this.close();
      this.pending.resolve(line);
      this.pending = undefined;
    });
    this.close = () => {
      if (this.activeDeviceId === undefined) return;
      this.activeDeviceId = undefined;
      this.pending?.reject(new RpcProtocolError("DISCONNECTED", "Simulator HID disconnected"));
      child.stdin.end();
      if (this.pending?.preparing) child.kill("SIGKILL");
    };
    child.on("error", this.close);
    child.stdin.on("error", this.close);
    lines.on("error", this.close);
    lines.once("close", this.close);
  }

  async request(
    command: string,
    signal: AbortSignal,
    submission?: Pick<InputSubmission, "onSubmit"> & { progress?: TrackProgress },
  ): Promise<string> {
    signal.throwIfAborted();
    if (this.activeDeviceId === undefined)
      throw new RpcProtocolError("DISCONNECTED", "Simulator HID disconnected");
    const abort = () => {
      if (submission) {
        // EOF interrupts the hold. Leave stdout open for the release receipt.
        this.child.stdin.end();
        return;
      }
      this.pending?.reject(signal.reason);
      this.close();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const line = await new Promise<string>((resolve, reject) => {
        this.pending = {
          resolve,
          reject,
          preparing: !submission && !command.startsWith("release "),
        };
        this.child.stdin.write(`${command}\n`);
        if (submission) {
          const active = submission.onSubmit();
          if (submission.progress) this.pending.progress = submission.progress.start(active);
        }
      });
      if (line === "disconnected") {
        this.close();
        throw notSent(signal, "DISCONNECTED", "Simulator or HID connection lost");
      }
      if (line.startsWith("unavailable ")) {
        this.close();
        throw notSent(signal, "UNSUPPORTED", line.slice("unavailable ".length));
      }
      return line;
    } finally {
      this.pending = undefined;
      if (signal.aborted) this.close();
      signal.removeEventListener("abort", abort);
    }
  }
}

export class SimulatorInput implements InputBackend<IosDevice> {
  readonly platform = "ios";
  private stopped = false;
  // Retired helpers can still be releasing input. Track them until they exit.
  private readonly clients = new Set<SimulatorClient>();
  private readonly getLauncher: typeof simulatorLauncher;

  constructor(getLauncher: typeof simulatorLauncher = simulatorLauncher) {
    this.getLauncher = getLauncher;
  }

  private clientFor(id: string) {
    for (const client of this.clients) {
      if (client.activeDeviceId === id) return client;
    }
    return undefined;
  }

  retainDevices(devices: IosDevice[]) {
    const live = new Set(
      devices.filter((device) => device.state === "online").map((device) => device.id),
    );
    for (const client of this.clients) {
      if (client.activeDeviceId !== undefined && !live.has(client.activeDeviceId)) client.close();
    }
  }

  async close() {
    this.stopped = true;
    this.retainDevices([]);
    await Promise.all(Array.from(this.clients, (client) => client.exited));
  }

  quantize(point: Point) {
    return point;
  }

  private async prepare(device: IosDevice, command: string, signal: AbortSignal) {
    let client = this.clientFor(device.id);
    try {
      if (!client) {
        const launch = await this.getLauncher(signal);
        signal.throwIfAborted();
        if (this.stopped) throw new RpcProtocolError("DISCONNECTED", "Simulator input stopped");
        const created = new SimulatorClient(launch(device.id), device.id);
        this.clients.add(created);
        void created.exited.then(() => this.clients.delete(created));
        client = created;
      }
      const line = await client.request(command, signal);
      return { client, line };
    } catch (error) {
      client?.close();
      signal.throwIfAborted();
      if (error instanceof RpcProtocolError) throw error;
      throw unavailable();
    }
  }

  async prepareKey(
    device: IosDevice,
    key: DeviceKey,
    _app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<SendKey> {
    if (key === "BACK") throw new RpcProtocolError("UNSUPPORTED", "BACK requires Android");
    const { client, line } = await this.prepare(device, "keys", signal);
    if (!line.split(" ").includes(key)) {
      throw new RpcProtocolError("UNSUPPORTED", `Simulator does not support ${key}`);
    }
    return async (options) => {
      const result = await client.request(
        `key ${key} ${options.deadlineMs}`,
        options.signal,
        options,
      );
      return this.keyReceipt(client, result, options.signal);
    };
  }

  async screen(
    device: IosDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
  ): Promise<InputScreen> {
    const { client, line } = await this.prepare(device, "screen", signal);
    const match = /^(\d+) (\d+) (0|90|180|270)$/.exec(line);
    if (!match) {
      client.close();
      throw unavailable();
    }
    const display = {
      width: Number(match[1]),
      height: Number(match[2]),
      rotation: Number(match[3]),
    };
    if (!readRegions || !app?.keyboard?.frame) return display;
    const { screen, frame } = app.keyboard;
    const scale = screen.unit === "pt" ? screen.scale : 1;
    if (
      screen.rotation !== display.rotation ||
      Math.round(screen.width * scale) !== display.width ||
      Math.round(screen.height * scale) !== display.height
    )
      return display;
    return {
      ...display,
      imeRegions: [
        {
          x: frame.x * scale,
          y: frame.y * scale,
          width: frame.width * scale,
          height: frame.height * scale,
        },
      ],
    };
  }

  private async releaseContact(device: IosDevice, contact: string, signal: AbortSignal) {
    await this.screen(device, undefined, signal, false);
    const replacement = this.clientFor(device.id);
    return (await replacement?.request(`release ${contact}`, signal)) === "released";
  }

  async sendPointGesture(
    device: IosDevice,
    gesture: PointGesture,
    screen: InputScreen,
    options: GestureSubmission,
  ) {
    return (await this.send(device, pointPlan(gesture, tapDurationMs), screen, options)).via;
  }

  sendTracks(
    device: IosDevice,
    gesture: PreparedTracks,
    screen: InputScreen,
    options: GestureSubmission,
  ) {
    return this.send(device, gesture, screen, options);
  }

  private async send(
    device: IosDevice,
    plan: TouchPlan,
    { width, height, rotation }: InputScreen,
    { signal, deadlineMs, onSubmit, revalidate }: GestureSubmission,
  ) {
    const client = this.clientFor(device.id);
    if (!client) throw new RpcProtocolError("DISCONNECTED", "Simulator HID disconnected");
    const progress = new TrackProgress(plan);
    let via: "indigo" | "dtuhid" | undefined;
    try {
      const ready = await client.request(`plan ${JSON.stringify(plan)}`, signal);
      if (ready === "ready dtuhid") via = "dtuhid";
      else if (ready === "ready indigo") via = "indigo";
      else throw new RpcProtocolError("PROTOCOL_MISMATCH", "Expected simulator gesture readiness");
      if (via === "indigo" && plan.action === "gesture" && plan.endAction === "cancel")
        throw new RpcProtocolError("UNSUPPORTED", "Indigo cannot cancel touches");
      await revalidate();
      signal.throwIfAborted();
      if (this.clientFor(device.id) !== client)
        throw new RpcProtocolError("DISCONNECTED", "Simulator changed during input preparation");
      const line = await client.request(
        `gesture ${width} ${height} ${rotation} ${deadlineMs}`,
        signal,
        { onSubmit, progress },
      );
      if (line === "changed")
        throw notSent(signal, "INVALID_ARGS", "Simulator screen changed before gesture");
      if (line === "coincident")
        throw notSent(
          signal,
          "INVALID_ARGS",
          "Gesture endpoints coincide in simulator coordinates",
        );
      if (line === "second_changed")
        throw new RpcProtocolError("INVALID_ARGS", "Simulator screen changed between taps");
      if (line === "second_disconnected")
        throw new RpcProtocolError("DISCONNECTED", "Simulator restarted between taps");
      if (line === "unknown")
        throw new RpcProtocolError("DISCONNECTED", "Touch release unconfirmed");
      return { via, actualDurationMs: progress.finish(line, signal) };
    } catch (cause) {
      client.close();
      await client.exited;
      const error =
        signal.reason instanceof RpcProtocolError &&
        !(cause instanceof RpcProtocolError && cause.data)
          ? signal.reason
          : cause;
      if (via !== "indigo" || this.stopped) throw error;
      return progress.recover(error, deadlineMs, (contacts, timeout) =>
        this.releaseContact(device, contacts, AbortSignal.timeout(timeout)),
      );
    }
  }

  private keyReceipt(client: SimulatorClient, line: string, signal: AbortSignal): "indigo" {
    if (line === "released" || line === "failed_released") {
      client.close();
      const reason =
        signal.reason instanceof RpcProtocolError
          ? signal.reason
          : line === "released"
            ? new RpcProtocolError("TIMEOUT", "Simulator key interrupted")
            : new RpcProtocolError("DISCONNECTED", "Simulator HID input failed");
      throw new RpcProtocolError(reason.code, reason.message, { release: "confirmed" });
    }
    if (line === "expired") {
      throw notSent(signal, "TIMEOUT", "Simulator key expired before submission");
    }
    if (line === "changed")
      throw notSent(signal, "DISCONNECTED", "Simulator changed before key submission");
    if (line !== "sent") {
      signal.throwIfAborted();
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid simulator key receipt");
    }
    return "indigo";
  }
}
