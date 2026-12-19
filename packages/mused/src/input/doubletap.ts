import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputExchange } from "./input-backend.ts";
import type { ActiveInput } from "./input-execution.ts";

export class DoubleTap implements InputExchange {
  private phase: "first" | "interval" | "second" | "complete" = "first";

  constructor(private readonly input: ActiveInput) {}

  receive(line: string): "progress" | "continue" | "terminal" {
    switch (line) {
      case "tap 1":
        this.expect("first");
        this.phase = "interval";
        this.input.report({ completedTaps: 1, release: "confirmed" });
        return "progress";
      case "ready":
        this.expect("interval");
        this.input.checkBeforeSend();
        this.phase = "second";
        this.input.report({ completedTaps: 1, release: "unknown" });
        return "continue";
      case "tap 2":
        this.expect("second");
        this.phase = "complete";
        this.input.report({ completedTaps: 2, release: "confirmed" });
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
