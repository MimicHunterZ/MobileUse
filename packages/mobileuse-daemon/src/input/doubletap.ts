import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ActiveInput } from "./input-execution.ts";

export class DoubleTap {
  private phase: "first" | "interval" | "second" | "complete" = "first";
  private readonly input: ActiveInput;

  constructor(input: ActiveInput) {
    this.input = input;
  }

  get completedTaps() {
    if (this.phase === "first") return 0;
    return this.phase === "complete" ? 2 : 1;
  }

  receive(line: string): "progress" | "continue" | "terminal" {
    switch (line) {
      case "tap 1":
        this.expect("first");
        this.phase = "interval";
        this.input.report({ delivery: "unknown", completedTaps: 1, release: "confirmed" });
        return "progress";
      case "ready":
        this.expect("interval");
        this.input.checkBeforeSend();
        this.phase = "second";
        this.input.report({ delivery: "unknown", completedTaps: 1, release: "unknown" });
        return "continue";
      case "tap 2":
        this.expect("second");
        this.phase = "complete";
        this.input.report({ delivery: "unknown", completedTaps: 2, release: "confirmed" });
        return "progress";
      case "sent":
        this.expect("complete");
        return "terminal";
      default:
        return "terminal";
    }
  }

  private expect(phase: DoubleTap["phase"]) {
    if (this.phase !== phase) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Expected doubletap phase ${phase}, got ${this.phase}`,
      );
    }
  }
}
