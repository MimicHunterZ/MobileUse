import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";
import { TouchReceipt } from "./adb-plan.ts";
import { adbError, adbShell } from "./adb-shell.ts";
import type { GestureSubmission } from "./input-backend.ts";
import type { TouchPlan } from "./touch-plan.ts";

function deploy(size: number, cancel: boolean) {
  return `file=$(mktemp /data/local/tmp/mobileuse-touch.XXXXXX) || exit 1
    trap 'rm -f "$file"' EXIT HUP TERM
    dd bs=1 count=${size} of="$file" 2>/dev/null && chmod 400 "$file" || exit 1
    CLASSPATH="$file" app_process / MobileUseGesture${cancel ? " cancel" : "\n    echo stopped"}`;
}

function disconnected() {
  return new RpcProtocolError("DISCONNECTED", "Android touch helper disconnected");
}

function mismatch() {
  return new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Android touch response");
}

class TouchSession {
  readonly exited: Promise<void>;
  readonly device: AndroidDevice;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly payload: Buffer;
  private id = 0;
  private pending: { receive(line: string): void; reject(error: unknown): void } | undefined;
  private failure: RpcProtocolError | undefined;
  private stopped = false;
  private initialized = false;
  private busy = false;
  private retired = false;

  constructor(adbPath: string, device: AndroidDevice, helper: URL) {
    this.device = device;
    try {
      this.payload = readFileSync(helper);
    } catch {
      throw new RpcProtocolError("UNSUPPORTED", "Missing Android touch helper");
    }
    const child = spawn(adbPath, [
      "-t",
      device.transportId,
      "shell",
      "-T",
      deploy(this.payload.length, false),
    ]);
    this.child = child;
    this.exited = new Promise((resolve) => child.once("close", () => resolve()));
    const fail = (error: NodeJS.ErrnoException) => this.fail(adbError(error));
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stderr.on("error", fail);
    child.stderr.on("data", (chunk) => {
      const error = adbError(new Error(chunk.toString().trim()));
      if (error.code === "DISCONNECTED") this.fail(error);
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("error", fail);
    lines.on("close", () => this.fail(disconnected()));
    lines.on("line", (line) => {
      if (line === "stopped") {
        // A local adb exit alone cannot establish that the remote injector has stopped.
        this.stopped = true;
        this.fail(
          this.initialized
            ? disconnected()
            : new RpcProtocolError("UNSUPPORTED", "Cannot prepare Android touch helper"),
        );
        return;
      }
      const prefix = `${this.id} `;
      try {
        if (this.stopped || !this.pending || !line.startsWith(prefix)) throw mismatch();
        this.pending.receive(line.slice(prefix.length));
      } catch (error) {
        this.fail(error instanceof RpcProtocolError ? error : mismatch());
      }
    });
  }

  get available() {
    const { stdin, stdout, exitCode, signalCode } = this.child;
    return (
      !this.retired &&
      !this.stopped &&
      !this.failure &&
      stdin.writable &&
      !stdout.readableEnded &&
      exitCode === null &&
      signalCode === null
    );
  }

  private fail(error: RpcProtocolError) {
    this.failure ??= error;
    this.pending?.reject(this.failure);
    this.pending = undefined;
    this.child.stdin.end();
  }

  close() {
    this.retired = true;
    this.child.stdin.end();
  }

  private check({ signal, deadlineMs }: GestureSubmission) {
    signal.throwIfAborted();
    if (!this.available) throw this.failure ?? disconnected();
    if (Date.now() >= deadlineMs)
      throw new RpcProtocolError("TIMEOUT", "Android touch deadline exceeded");
  }

  private async exchange(command: string | Buffer, receipt?: TouchReceipt) {
    const line = await new Promise<string>((resolve, reject) => {
      this.pending = {
        receive: (line) => {
          if (receipt?.receive(line) === "progress") return;
          this.pending = undefined;
          resolve(line);
        },
        reject,
      };
      // At most one write is outstanding. The peer must consume it before replying.
      this.child.stdin.write(command);
    });
    if (this.failure?.code === "PROTOCOL_MISMATCH") throw this.failure;
    return line;
  }

  async execute(plan: TouchPlan, options: GestureSubmission, focus?: () => Promise<void>) {
    if (this.busy) throw mismatch();
    this.busy = true;
    const { signal, deadlineMs } = options;
    const id = ++this.id;
    let receipt: TouchReceipt | undefined;
    const interrupt = () => {
      this.child.stdin.end();
      if (!receipt) this.child.kill();
    };
    signal.addEventListener("abort", interrupt, { once: true });
    try {
      const data = `${JSON.stringify({ id, ...plan })}\n`;
      this.check(options);
      const ready = await this.exchange(
        id === 1 ? Buffer.concat([this.payload, Buffer.from(data)]) : data,
      );
      if (ready !== "ready") throw mismatch();
      this.initialized = true;
      const budget = deadlineMs - Date.now();
      this.check(options);
      await options.revalidate();
      this.check(options);
      receipt = new TouchReceipt(plan, options.onSubmit());
      let line = await this.exchange(`${id} continue ${budget}\n`, receipt);
      if (line === "next") {
        this.check(options);
        await focus?.();
        this.check(options);
        receipt.allowSecondTap();
        line = await this.exchange(`${id} next\n`, receipt);
      }
      return receipt.progress.finish(line, signal);
    } catch (cause) {
      this.child.stdin.end();
      const error =
        signal.reason instanceof RpcProtocolError
          ? signal.reason
          : this.retired
            ? disconnected()
            : cause;
      // When no contact needs recovery, the failure is final even if app_process exits slowly.
      if (!receipt?.progress.hasContacts) options.reject(error);
      await this.exited;
      if (!receipt || !this.stopped || this.retired) throw error;
      return receipt.progress.recover(error, deadlineMs, async (contacts, timeout) => {
        const cleanup = adbShell(
          this.child.spawnfile,
          this.device,
          deploy(this.payload.length, true),
          { timeout },
        );
        cleanup.child.stdin?.on("error", () => {});
        cleanup.child.stdin?.end(Buffer.concat([this.payload, Buffer.from(`${contacts}\n`)]));
        return (await cleanup).stdout.trim() === "released";
      });
    } finally {
      signal.removeEventListener("abort", interrupt);
      this.busy = false;
    }
  }
}

export class AdbTouches {
  private readonly adbPath: string;
  private readonly helper: URL;
  private readonly sessions = new Map<string, TouchSession>();
  private readonly running = new Set<TouchSession>();
  private readonly requests = new Set<Promise<number>>();
  private closed = false;

  constructor(adbPath: string, helper: URL) {
    this.adbPath = adbPath;
    this.helper = helper;
  }

  retainDevices(devices: AndroidDevice[]) {
    for (const session of this.running) {
      const { id, transportId } = session.device;
      if (
        !devices.some((d) => d.id === id && d.state === "online" && d.transportId === transportId)
      )
        session.close();
    }
  }

  async close() {
    this.closed = true;
    this.retainDevices([]);
    await Promise.allSettled([
      ...this.requests,
      ...Array.from(this.running, (session) => session.exited),
    ]);
  }

  async send(
    device: AndroidDevice,
    plan: TouchPlan,
    options: GestureSubmission,
    focus?: () => Promise<void>,
  ) {
    options.signal.throwIfAborted();
    if (this.closed) throw disconnected();
    const request = this.session(device).execute(plan, options, focus);
    this.requests.add(request);
    try {
      return await request;
    } finally {
      this.requests.delete(request);
    }
  }

  private session(device: AndroidDevice) {
    const previous = this.sessions.get(device.id);
    if (previous?.available && previous.device.transportId === device.transportId) return previous;
    previous?.close();
    const session = new TouchSession(this.adbPath, device, this.helper);
    this.sessions.set(device.id, session);
    this.running.add(session);
    void session.exited.then(() => {
      this.running.delete(session);
      if (this.sessions.get(device.id) === session) this.sessions.delete(device.id);
    });
    return session;
  }
}
