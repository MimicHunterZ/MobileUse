import { appendFileSync } from "node:fs";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ActiveInput } from "./input-execution.ts";
import type { PreparedTracks } from "./tracks.ts";

const { CI138_TRACE } = process.env;

export class TrackProgress {
  private readonly frames: PreparedTracks["frames"];
  private active: ActiveInput | undefined;
  private next = 0;
  private elapsed = 0;
  private contacts: string | undefined;

  constructor(gesture: PreparedTracks) {
    this.frames = gesture.frames;
  }

  readonly start = (input: ActiveInput) => {
    this.active = input;
    return this;
  };

  private get input() {
    if (!this.active)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Gesture progress before submission");
    return this.active;
  }

  receive(line: string): "progress" | "terminal" {
    if (line.startsWith("contacts ")) {
      this.contacts = line.slice("contacts ".length);
      this.input.report({ delivery: "unknown", release: "unknown" });
      return "progress";
    }
    if (line === "idle") {
      this.contacts = undefined;
      // A later DOWN can reach the device before its progress reaches the daemon.
      const final = this.next === this.frames.length - 1;
      this.input.report({ delivery: "unknown", release: final ? "confirmed" : "unknown" });
      return "progress";
    }
    if (!line.startsWith("frame ")) return "terminal";
    const [, index, ms] = line.split(" ");
    const frame = this.frames[this.next];
    const elapsed = Number(ms);
    if (
      !frame ||
      Number(index) !== this.next ||
      !Number.isFinite(elapsed) ||
      elapsed < frame.time ||
      elapsed < this.elapsed
    )
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid gesture frame timing");
    this.elapsed = elapsed;
    this.next++;
    return "progress";
  }

  async recover(
    error: unknown,
    deadlineMs: number,
    release: (contacts: string, timeoutMs: number) => Promise<boolean>,
  ): Promise<never> {
    if (CI138_TRACE)
      appendFileSync(
        CI138_TRACE,
        JSON.stringify({
          source: "recover",
          at: Date.now(),
          deadlineMs,
          message: error instanceof Error ? error.message : String(error),
          contacts: !!this.contacts,
        }) + "\n",
      );
    if (!this.active || !this.contacts) throw error;
    const timeout = Math.max(200, deadlineMs - Date.now());
    const confirmed = await release(this.contacts, timeout).catch(() => false);
    this.input.report({ delivery: "unknown", release: confirmed ? "confirmed" : "unknown" });
    const reason =
      error instanceof RpcProtocolError
        ? error
        : new RpcProtocolError("DISCONNECTED", "Gesture helper exited");
    throw new RpcProtocolError(reason.code, reason.message, {
      release: confirmed ? "confirmed" : "unknown",
    });
  }

  finish(line: string, signal: AbortSignal, cleanup?: Promise<unknown>) {
    const reason = signal.reason instanceof RpcProtocolError ? signal.reason : undefined;
    if (CI138_TRACE)
      appendFileSync(
        CI138_TRACE,
        JSON.stringify({
          source: "finish",
          at: Date.now(),
          line,
          aborted: signal.aborted,
          code: reason?.code,
          time: this.elapsed,
        }) + "\n",
      );
    if (line === "expired" && this.next === 0) {
      this.contacts = undefined;
      this.input.report({ delivery: "not_sent" });
      throw new RpcProtocolError(
        reason?.code ?? "TIMEOUT",
        reason?.message ?? "Gesture expired before first contact",
        { delivery: "not_sent" },
      );
    }
    if (line === "released" || line === "failed_released") {
      this.contacts = undefined;
      this.input.report({ delivery: "unknown", release: "confirmed" });
      const code = line === "released" ? "TIMEOUT" : "DISCONNECTED";
      throw new RpcProtocolError(reason?.code ?? code, reason?.message ?? "Gesture interrupted", {
        release: "confirmed",
      });
    }
    if (line !== "sent" || this.next !== this.frames.length || this.contacts)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete gesture receipt", {
        release: "unknown",
      });
    this.input.report({ delivery: "sent", cleanup });
    return this.elapsed;
  }
}
