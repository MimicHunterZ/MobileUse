import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { InputResult, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { InputBackend, InputScreen, PressOptions } from "./input-router.ts";
import type { ConnectedApp } from "./registry.ts";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("./muse-indigo", import.meta.url));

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

// InputRouter serializes requests for a UDID, including both screen checks and submission.
class Indigo {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (line: string) => void; reject: (error: unknown) => void };
  private closed = false;
  contact?: string;
  readonly close: () => void;

  constructor(developer: string, udid: string, remove: () => void) {
    const child = spawn(helper, [developer, udid]);
    this.child = child;
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      if (line.startsWith("contact ")) {
        this.contact = line.slice("contact ".length);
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

  async request(command: string, signal: AbortSignal, submit?: () => void): Promise<string> {
    signal.throwIfAborted();
    if (this.closed) throw unavailable();
    const abort = () => {
      if (submit) {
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
        submit?.();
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

export class SimulatorInput implements InputBackend {
  readonly platform = "ios";
  private readonly clients = new Map<string, Indigo>();

  retainDevices(devices: DiscoveredDevice[]) {
    const live = new Set(devices.map((device) => device.id));
    for (const [id, client] of this.clients) {
      if (!live.has(id)) client.close();
    }
  }

  quantize(point: Point) {
    return point;
  }

  async screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
  ): Promise<InputScreen> {
    let client = this.clients.get(device.id);
    try {
      if (!client) {
        const { stdout } = await exec("/usr/bin/xcode-select", ["-p"], { signal });
        signal.throwIfAborted();
        client = new Indigo(stdout.trim(), device.id, () => this.clients.delete(device.id));
        this.clients.set(device.id, client);
      }
      const line = await client.request("screen", signal);
      const match = /^(\d+) (\d+) (0|90|180|270)$/.exec(line);
      if (!match) throw unavailable();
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
    } catch (error) {
      client?.close();
      signal.throwIfAborted();
      if (error instanceof RpcProtocolError && error.code === "UNSUPPORTED") throw error;
      throw unavailable();
    }
  }

  private async releaseContact(device: DiscoveredDevice, contact: string, signal: AbortSignal) {
    await this.screen(device, undefined, signal, false);
    const replacement = this.clients.get(device.id);
    return (await replacement?.request(`release ${contact}`, signal)) === "released";
  }

  async press(
    device: DiscoveredDevice,
    point: Point,
    { width, height, rotation }: InputScreen,
    { end = point, durationMs, deadlineMs, signal, onSubmit }: PressOptions,
  ): Promise<InputResult> {
    const client = this.clients.get(device.id);
    if (!client) throw unavailable();
    let line: string;
    try {
      line = await client.request(
        `press ${width} ${height} ${rotation} ${point.x} ${point.y} ${deadlineMs} ${durationMs ?? 50} ${end.x} ${end.y}`,
        signal,
        onSubmit,
      );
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
          : new RpcProtocolError("TIMEOUT", "Simulator press interrupted");
      throw new RpcProtocolError(reason.code, reason.message, { release: "confirmed" });
    }
    if (line === "expired") {
      throw notSent(signal, "TIMEOUT", "Simulator press expired before submission");
    }
    if (line === "changed") {
      throw notSent(signal, "INVALID_ARGS", "Simulator screen changed before press");
    }
    if (line !== "sent") {
      signal.throwIfAborted();
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid simulator press receipt");
    }
    return { deviceId: device.id, via: "indigo", delivery: "sent", point };
  }
}
