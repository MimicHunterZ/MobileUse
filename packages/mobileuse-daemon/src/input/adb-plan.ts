import type { Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { DoubleTap } from "./doubletap.ts";
import type { ActiveInput } from "./input-execution.ts";
import type { PointGesture } from "./input-gesture.ts";
import { TrackProgress } from "./track-progress.ts";
import type { PreparedTracks } from "./tracks.ts";

export type TouchPlan =
  | PreparedTracks
  | {
      action: PointGesture["action"];
      frames: PreparedTracks["frames"];
    };

export function pointPlan(gesture: PointGesture): TouchPlan {
  const { action, point } = gesture;
  const frames: PreparedTracks["frames"] = [];
  function segment(time: number, from: Point, until: number, to: Point) {
    frames.push({ time, up: [], segments: [[0, from.x, from.y, until, to.x, to.y]] });
  }
  function up(time: number) {
    frames.push({ time, up: [0], segments: [] });
  }
  if (action === "tap" || action === "doubletap") {
    // Separate ordered frames preserve the same timestamp without merging DOWN and UP.
    segment(0, point, 0, point);
    up(0);
    if (action === "doubletap") {
      const { intervalMs } = gesture;
      segment(intervalMs, point, intervalMs, point);
      up(intervalMs);
    }
  } else {
    const hold = action === "drag" ? gesture.holdMs : 0;
    const pause = action === "drag" ? gesture.pauseMs : 0;
    const end = gesture.end ?? point;
    const arrival = hold + gesture.durationMs;
    if (hold) segment(0, point, hold, point);
    segment(hold, point, arrival, end);
    if (pause) segment(arrival, end, arrival + pause, end);
    up(arrival + pause);
  }
  return { action, frames };
}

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
  private readonly taps: DoubleTap | undefined;
  private downTime: number | undefined;

  constructor(plan: TouchPlan, input: ActiveInput) {
    this.expected = steps(plan);
    this.taps = plan.action === "doubletap" ? new DoubleTap(input) : undefined;
    this.progress = new TrackProgress(plan).start({
      checkBeforeSend: input.checkBeforeSend,
      report: (value) => {
        const count = this.taps?.completedTaps;
        if (value.delivery !== "unknown" || !count) return input.report(value);
        if (count === 2)
          input.report({ delivery: "unknown", completedTaps: 2, release: "confirmed" });
        else input.report({ ...value, completedTaps: 1 });
      },
    });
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
    } else if (line === "sent") {
      this.taps?.receive(line);
      return "terminal";
    } else {
      this.downTime = undefined;
      this.progress.receive(line);
      this.taps?.receive(this.taps.completedTaps ? "tap 2" : "tap 1");
      return "progress";
    }
    return this.progress.receive(line);
  }

  allowSecondTap() {
    if (!this.taps) mismatch();
    this.taps.receive("ready");
  }
}
