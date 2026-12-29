import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, unlinkSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { DeviceKey, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { IosDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import { DoubleTap } from "./doubletap.ts";
import {
  type GestureSubmission,
  type InputBackend,
  type InputExchange,
  receiveInputLine,
  type SendKey,
  type StartExchange,
} from "./input-backend.ts";
import type { InputScreen } from "./input-display.ts";
import type { InputSubmission } from "./input-execution.ts";
import type { PointGesture } from "./input-gesture.ts";
import { TrackProgress } from "./track-progress.ts";
import type { PreparedTracks } from "./tracks.ts";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("./mobileuse-indigo", import.meta.url));

function unavailable() {
  return new RpcProtocolError(
    "UNSUPPORTED",
    "Simulator input requires CoreSimulator below 1155.4 and an available Indigo HID service",
  );
}

function notSent(signal: AbortSignal, code: RpcProtocolError["code"], message: string) {
  const reason = signal.reason;
  if (reason instanceof RpcProtocolError) {
    return new RpcProtocolError(reason.code, reason.message, { delivery: "not_sent" });
  }
  return new RpcProtocolError(code, message, { delivery: "not_sent" });
}

async function indigoLauncher(signal: AbortSignal) {
  const { stdout } = await exec("/usr/bin/xcode-select", ["-p"], { signal });
  signal.throwIfAborted();
  return (udid: string) => spawn(helper, [stdout.trim(), udid]);
}

// Input execution serializes requests for a UDID, including preparation and submission.
class Indigo {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending:
    | {
        exchange?: InputExchange;
        resolve: (line: string) => void;
        reject: (error: unknown) => void;
      }
    | undefined;
  private closed = false;
  contact: string | undefined;
  readonly close: () => void;

  constructor(child: ChildProcessWithoutNullStreams, remove: () => void) {
    this.child = child;
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.startsWith("contact ")) {
        const { CI138_TRACE: file } = process.env;
        if (file && !this.contact && existsSync(`${file}.pause`)) {
          unlinkSync(`${file}.pause`);
          const at = Date.now();
          const stopped = child.kill("SIGSTOP");
          setTimeout(() => {
            const resumed = child.kill("SIGCONT");
            appendFileSync(
              file,
              `${JSON.stringify({ source: "pause", pid: child.pid, at, ms: Date.now() - at, stopped, resumed })}\n`,
            );
          }, 650);
        }
        this.contact = line.slice("contact ".length);
        return;
      }
      try {
        const exchange = this.pending?.exchange;
        if (exchange && !receiveInputLine(exchange, line, child.stdin)) return;
      } catch (error) {
        this.pending?.reject(error);
        this.close();
        return;
      }
      this.contact = undefined;
      this.pending?.resolve(line);
    });
    this.close = () => {
      if (this.closed) return;
      this.closed = true;
      remove();
      this.pending?.reject(new RpcProtocolError("DISCONNECTED", "Simulator HID disconnected"));
      child.stdin.end();
    };
    child.on("error", this.close);
    child.stdin.on("error", this.close);
    lines.on("error", this.close);
    lines.once("close", this.close);
  }

  async request(
    command: string,
    signal: AbortSignal,
    submission?: Pick<InputSubmission, "onSubmit"> & { start?: StartExchange },
  ): Promise<string> {
    signal.throwIfAborted();
    if (this.closed) throw unavailable();
    const abort = () => {
      if (submission) {
        // EOF interrupts the hold. Leave stdout open for the release receipt.
        this.child.stdin.end();
        return;
      }
      this.pending?.reject(signal.reason);
      this.close();
      this.child.kill("SIGKILL");
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const line = await new Promise<string>((resolve, reject) => {
        this.pending = { resolve, reject };
        this.child.stdin.write(`${command}\n`);
        if (submission) {
          const active = submission.onSubmit();
          if (submission.start) this.pending.exchange = submission.start(active);
        }
      });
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
  private readonly clients = new Map<string, Indigo>();
  private readonly getLauncher: typeof indigoLauncher;

  constructor(getLauncher: typeof indigoLauncher = indigoLauncher) {
    this.getLauncher = getLauncher;
  }

  retainDevices(devices: IosDevice[]) {
    const live = new Set(devices.map((device) => device.id));
    for (const [id, client] of this.clients) {
      if (!live.has(id)) client.close();
    }
  }

  quantize(point: Point) {
    return point;
  }

  private async prepare(device: IosDevice, command: string, signal: AbortSignal) {
    let client = this.clients.get(device.id);
    try {
      if (!client) {
        const launch = await this.getLauncher(signal);
        signal.throwIfAborted();
        client = new Indigo(launch(device.id), () => this.clients.delete(device.id));
        this.clients.set(device.id, client);
      }
      const line = await client.request(command, signal);
      return { client, line };
    } catch (error) {
      client?.close();
      signal.throwIfAborted();
      if (error instanceof RpcProtocolError && error.code === "UNSUPPORTED") throw error;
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
      return this.receipt(client, result, options.signal, "key");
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
    const replacement = this.clients.get(device.id);
    return (await replacement?.request(`release ${contact}`, signal)) === "released";
  }

  async sendPointGesture(
    device: IosDevice,
    gesture: PointGesture,
    { width, height, rotation }: InputScreen,
    options: InputSubmission,
  ): Promise<"indigo"> {
    const { deadlineMs, signal, onSubmit } = options;
    const { point } = gesture;
    const start = `${width} ${height} ${rotation} ${point.x} ${point.y} ${deadlineMs}`;
    const tapDurationMs = 50;
    let command: string;
    let exchange: StartExchange | undefined;
    switch (gesture.action) {
      case "doubletap":
        command = `doubletap ${start} ${tapDurationMs} ${gesture.intervalMs}`;
        exchange = (input) => new DoubleTap(input);
        break;
      case "drag":
        command = `drag ${start} ${gesture.durationMs} ${gesture.end.x} ${gesture.end.y} ${gesture.holdMs} ${gesture.pauseMs}`;
        break;
      case "tap":
      case "longpress":
      case "swipe": {
        const end = gesture.end ?? point;
        command = `press ${start} ${gesture.durationMs ?? tapDurationMs} ${end.x} ${end.y}`;
        break;
      }
    }
    const client = this.clients.get(device.id);
    if (!client) throw unavailable();
    let line: string;
    try {
      line = await client.request(command, signal, {
        onSubmit,
        ...(exchange && { start: exchange }),
      });
    } catch (error) {
      // A killed helper cannot send UP. Never replay DOWN or resume the swipe.
      if (
        client.contact &&
        !signal.aborted &&
        error instanceof RpcProtocolError &&
        error.code === "DISCONNECTED"
      ) {
        const contact = client.contact;
        client.close();
        const released = await this.releaseContact(device, contact, signal).catch(() => false);
        if (released)
          throw new RpcProtocolError(error.code, error.message, { release: "confirmed" });
      }
      throw error;
    }
    return this.receipt(client, line, signal, "press");
  }

  async sendTracks(
    device: IosDevice,
    gesture: PreparedTracks,
    { width, height, rotation }: InputScreen,
    { signal, deadlineMs, onSubmit, revalidate }: GestureSubmission,
  ) {
    const client = this.clients.get(device.id);
    if (!client) throw unavailable();
    const progress = new TrackProgress(gesture);
    try {
      const plan = `tracks ${gesture.peak} ${JSON.stringify(gesture.frames)}`;
      if ((await client.request(plan, signal)) !== "ready")
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Expected simulator gesture readiness");
      await revalidate();
      if (this.clients.get(device.id) !== client) throw unavailable();
      const line = await client.request(
        `gesture ${width} ${height} ${rotation} ${deadlineMs}`,
        signal,
        { onSubmit, start: progress.start },
      );
      if (line === "changed")
        throw notSent(signal, "INVALID_ARGS", "Simulator changed before gesture");
      return { via: "indigo" as const, actualDurationMs: progress.finish(line, signal) };
    } catch (error) {
      client.close();
      return progress.recover(error, deadlineMs, (contacts, timeout) =>
        this.releaseContact(device, contacts, AbortSignal.timeout(timeout)),
      );
    }
  }

  private receipt(
    client: Indigo,
    line: string,
    signal: AbortSignal,
    action: "press" | "key",
  ): "indigo" {
    if (line === "failed_released") {
      client.close();
      const error =
        signal.reason instanceof RpcProtocolError
          ? signal.reason
          : new RpcProtocolError("DISCONNECTED", "Simulator HID input failed");
      throw new RpcProtocolError(error.code, error.message, { release: "confirmed" });
    }
    if (line === "released") {
      const reason =
        signal.reason instanceof RpcProtocolError
          ? signal.reason
          : new RpcProtocolError("TIMEOUT", `Simulator ${action} interrupted`);
      throw new RpcProtocolError(reason.code, reason.message, { release: "confirmed" });
    }
    if (line === "expired") {
      throw notSent(signal, "TIMEOUT", `Simulator ${action} expired before submission`);
    }
    if (line === "coincident") {
      throw notSent(signal, "INVALID_ARGS", "Drag endpoints coincide in simulator coordinates");
    }
    if (line === "changed" && action === "key") {
      throw notSent(signal, "DISCONNECTED", "Simulator changed before key submission");
    }
    if (line === "changed") {
      throw notSent(signal, "INVALID_ARGS", "Simulator screen changed before press");
    }
    if (line !== "sent") {
      signal.throwIfAborted();
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid simulator ${action} receipt`);
    }
    return "indigo";
  }
}
