import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { InputResult, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { InputBackend, InputScreen } from "./input-router.ts";
import type { ConnectedApp } from "./registry.ts";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("./muse-indigo", import.meta.url));

function unavailable() {
  return new RpcProtocolError(
    "UNSUPPORTED",
    "Simulator input requires CoreSimulator below 1155.4 and an available Indigo HID service",
  );
}

// InputRouter serializes requests for a UDID, including both screen checks and submission.
class Indigo {
  private readonly child: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (line: string) => void; reject: (error: unknown) => void };
  private closed = false;
  readonly close: () => void;

  constructor(developer: string, udid: string, remove: () => void) {
    const child = spawn(helper, [developer, udid]);
    this.child = child;
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => this.pending?.resolve(line));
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
      this.pending?.reject(
        submit ? new RpcProtocolError("TIMEOUT", "Simulator tap timed out") : signal.reason,
      );
      this.close();
      this.child.kill();
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      return await new Promise<string>((resolve, reject) => {
        this.pending = { resolve, reject };
        this.child.stdin.write(`${command}\n`);
        submit?.();
      });
    } finally {
      this.pending = undefined;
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
      if (line.startsWith("unavailable ")) {
        throw new RpcProtocolError("UNSUPPORTED", line.slice("unavailable ".length));
      }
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

  async tap(
    device: DiscoveredDevice,
    point: Point,
    { width, height, rotation }: InputScreen,
    timeoutMs: number,
    onSubmit: () => void,
  ): Promise<InputResult> {
    if (point.x >= width || point.y >= height) {
      throw new RpcProtocolError("INVALID_ARGS", `Tap outside ${width}x${height} display`);
    }
    const client = this.clients.get(device.id);
    if (!client) throw unavailable();
    const line = await client.request(
      `tap ${width} ${height} ${rotation} ${point.x} ${point.y} ${Date.now() + timeoutMs}`,
      AbortSignal.timeout(timeoutMs),
      onSubmit,
    );
    if (line === "expired") {
      throw new RpcProtocolError("TIMEOUT", "Simulator tap expired before submission", {
        delivery: "not_sent",
      });
    }
    if (line === "changed") {
      throw new RpcProtocolError("INVALID_ARGS", "Simulator screen changed before tap", {
        delivery: "not_sent",
      });
    }
    if (line !== "sent") {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid simulator tap receipt");
    }
    return { deviceId: device.id, via: "indigo", delivery: "sent", point };
  }
}
