import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ActiveInput } from "./input-execution.ts";
import type { TouchPlan } from "./touch-plan.ts";

type TapPhase = "first" | "interval" | "second" | "complete";

export class TrackProgress {
  private readonly plan: TouchPlan;
  private tap: TapPhase | undefined;
  private active: ActiveInput | undefined;
  private next = 0;
  private elapsed = 0;
  private released = false;
  private contacts: string | undefined;

  constructor(plan: TouchPlan) {
    this.plan = plan;
  }

  start(input: ActiveInput) {
    if (this.plan.action === "doubletap") this.tap = "first";
    this.active = input;
    return this;
  }

  private get input() {
    if (!this.active)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Gesture progress before submission");
    return this.active;
  }

  get hasContacts() {
    return this.contacts !== undefined;
  }

  private expectTap(phase: TapPhase) {
    if (this.tap !== phase) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Expected doubletap phase ${phase}, got ${this.tap}`,
      );
    }
  }

  allowSecondTap() {
    if (!this.tap || this.next !== 2 || this.contacts)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected second tap");
    this.expectTap("interval");
    this.input.checkBeforeSend();
    this.tap = "second";
    this.release(false);
  }

  private release(confirmed: boolean) {
    if (this.tap === "complete") {
      this.input.report({ delivery: "unknown", release: "confirmed", completedTaps: 2 });
      return;
    }
    this.input.report({
      delivery: "unknown",
      release: confirmed ? "confirmed" : "unknown",
      ...((this.tap === "interval" || this.tap === "second") && { completedTaps: 1 }),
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
      if (this.tap) {
        this.expectTap(final ? "second" : "first");
        this.tap = final ? "complete" : "interval";
      }
      // A double tap waits for explicit permission before the next DOWN.
      this.release(final || this.tap === "interval");
      return "progress";
    }
    if (line === "sent" && this.tap) this.expectTap("complete");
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
