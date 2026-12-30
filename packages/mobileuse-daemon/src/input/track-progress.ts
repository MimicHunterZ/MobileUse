import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { DoubleTap } from "./doubletap.ts";
import type { ActiveInput } from "./input-execution.ts";
import type { TouchPlan } from "./touch-plan.ts";

export class TrackProgress {
  private readonly plan: TouchPlan;
  private taps: DoubleTap | undefined;
  private active: ActiveInput | undefined;
  private next = 0;
  private elapsed = 0;
  private released = false;
  private contacts: string | undefined;

  constructor(plan: TouchPlan) {
    this.plan = plan;
  }

  readonly start = (input: ActiveInput) => {
    if (this.plan.action === "doubletap") this.taps = new DoubleTap(input);
    this.active = input;
    return this;
  };

  private get input() {
    if (!this.active)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Gesture progress before submission");
    return this.active;
  }

  get hasContacts() {
    return this.contacts !== undefined;
  }

  allowSecondTap() {
    if (!this.taps || this.next !== 2 || this.contacts)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected second tap");
    this.taps.receive("ready");
  }

  private release(confirmed: boolean) {
    const count = this.taps?.completedTaps;
    if (count === 2)
      this.input.report({ delivery: "unknown", release: "confirmed", completedTaps: 2 });
    else
      this.input.report({
        delivery: "unknown",
        release: confirmed ? "confirmed" : "unknown",
        ...(count && { completedTaps: count }),
      });
  }

  receive(line: string): "progress" | "terminal" {
    if (line.startsWith("contacts ")) {
      this.released = false;
      this.contacts = line.slice("contacts ".length);
      this.release(false);
      return "progress";
    }
    if (line === "idle") {
      if (!this.contacts)
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected touch release");
      this.contacts = undefined;
      // A later DOWN can reach the device before its progress reaches the daemon.
      const final = this.next === this.plan.frames.length - 1;
      this.released = final;
      if (this.taps) this.taps.receive(final ? "tap 2" : "tap 1");
      else this.release(final);
      return "progress";
    }
    if (line === "sent") this.taps?.receive(line);
    if (!line.startsWith("frame ")) return "terminal";
    const [, index, ms, extra] = line.split(" ");
    const frame = this.plan.frames[this.next];
    const elapsed = Number(ms);
    if (
      !frame ||
      index !== String(this.next) ||
      !ms ||
      extra !== undefined ||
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
    if (!this.active || !this.contacts) throw error;
    const timeout = Math.max(200, deadlineMs - Date.now());
    const confirmed = await release(this.contacts, timeout).catch(() => false);
    this.release(confirmed);
    const reason =
      error instanceof RpcProtocolError
        ? error
        : new RpcProtocolError("DISCONNECTED", "Gesture helper exited");
    throw new RpcProtocolError(reason.code, reason.message, {
      release: confirmed ? "confirmed" : "unknown",
    });
  }

  finish(line: string, signal: AbortSignal) {
    const reason = signal.reason instanceof RpcProtocolError ? signal.reason : undefined;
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
      this.release(true);
      const code = line === "released" ? "TIMEOUT" : "DISCONNECTED";
      throw new RpcProtocolError(reason?.code ?? code, reason?.message ?? "Gesture interrupted", {
        release: "confirmed",
      });
    }
    if (line !== "sent" || this.next !== this.plan.frames.length || !this.released)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Incomplete gesture receipt", {
        release: "unknown",
      });
    this.input.report({ delivery: "sent" });
    return this.elapsed;
  }
}
