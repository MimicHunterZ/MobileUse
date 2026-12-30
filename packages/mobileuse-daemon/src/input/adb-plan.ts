import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ActiveInput } from "./input-execution.ts";
import type { TouchPlan } from "./touch-plan.ts";
import { TrackProgress } from "./track-progress.ts";

function* steps(plan: TouchPlan) {
  const ids = new Set<number>();
  for (const [index, frame] of plan.frames.entries()) {
    if (plan.action === "doubletap" && index === 2) yield "next";
    if (
      plan.action === "gesture" &&
      plan.endAction === "cancel" &&
      index === plan.frames.length - 1
    ) {
      ids.clear();
      yield "idle";
    } else {
      for (const id of frame.up) {
        ids.delete(id);
        yield ids.size ? ids : "idle";
      }
      for (const [id] of frame.segments) {
        if (ids.has(id)) continue;
        ids.add(id);
        yield ids;
      }
    }
    yield "frame";
  }
  yield "sent";
}

function mismatch(): never {
  throw new RpcProtocolError("PROTOCOL_MISMATCH", "Unexpected Android touch progress");
}

function contactTime(line: string, ids: Set<number>) {
  if (!line.startsWith("contacts ")) mismatch();
  let contacts: unknown;
  try {
    contacts = JSON.parse(line.slice("contacts ".length));
  } catch {
    mismatch();
  }
  if (
    !Array.isArray(contacts) ||
    contacts.length !== ids.size + 1 ||
    !Number.isSafeInteger(contacts[0]) ||
    contacts[0] < 0
  )
    mismatch();
  let i = 1;
  for (const id of ids) {
    const entry = contacts[i++];
    if (
      !Array.isArray(entry) ||
      entry.length !== 3 ||
      entry[0] !== id ||
      !Number.isFinite(entry[1]) ||
      !Number.isFinite(entry[2])
    )
      mismatch();
  }
  return contacts[0] as number;
}

export class TouchReceipt {
  readonly progress: TrackProgress;
  private readonly expected: ReturnType<typeof steps>;
  private downTime: number | undefined;

  constructor(plan: TouchPlan, input: ActiveInput) {
    this.expected = steps(plan);
    this.progress = new TrackProgress(plan).start(input);
  }

  receive(line: string): "progress" | "next" | "terminal" {
    if (line === "released" || line === "failed_released" || line === "expired") return "terminal";
    const step = this.expected.next().value;
    if (step instanceof Set) {
      const time = contactTime(line, step);
      if (this.downTime !== undefined && time !== this.downTime) mismatch();
      this.downTime = time;
    } else if (step === "frame") {
      if (!line.startsWith("frame ")) mismatch();
    } else if (line !== step) {
      mismatch();
    } else if (line === "next") {
      return "next";
    } else if (line === "idle") {
      this.downTime = undefined;
    }
    return this.progress.receive(line);
  }

  allowSecondTap() {
    this.progress.allowSecondTap();
  }
}
