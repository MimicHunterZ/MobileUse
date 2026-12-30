import type { Point } from "@mimichunterz/mobileuse-protocol";
import type { PointGesture } from "./input-gesture.ts";
import type { PreparedTracks } from "./tracks.ts";

export type TouchPlan =
  | PreparedTracks
  | {
      action: PointGesture["action"];
      frames: PreparedTracks["frames"];
    };

export function pointPlan(gesture: PointGesture, tapDurationMs: number): TouchPlan {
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
    segment(0, point, tapDurationMs, point);
    up(tapDurationMs);
    if (action === "doubletap") {
      const next = tapDurationMs + gesture.intervalMs;
      segment(next, point, next + tapDurationMs, point);
      up(next + tapDurationMs);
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
