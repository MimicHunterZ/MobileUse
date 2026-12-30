import { gestureDurationMs, type InputParams, type Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type InputScreen, pathPoint } from "./input-display.ts";
import type { TargetGeometry } from "./target-resolver.ts";

type Segment = [id: number, x: number, y: number, endMs: number, endX: number, endY: number];

interface Frame {
  time: number;
  up: number[];
  segments: Segment[];
  moveOnly?: true;
}

export interface PreparedTracks {
  action: "gesture";
  endAction?: "up" | "cancel";
  frames: Frame[];
  peak: number;
  plannedDurationMs: number;
}

export function prepareTracks(
  { target, tracks, endAction }: Extract<InputParams, { action: "gesture" }>,
  screen: InputScreen,
  geometry: TargetGeometry | undefined,
  quantize: (point: Point) => Point,
): PreparedTracks {
  const plannedDurationMs = gestureDurationMs(tracks);
  if (plannedDurationMs === undefined)
    throw new RpcProtocolError("INVALID_ARGS", "Gesture times must increase within each track");
  const bounds = target && geometry?.shape.bounds;
  if (target && !bounds) throw new RpcProtocolError("STALE_REF", "Missing gesture reference");
  if (bounds && !(bounds.width > 0 && bounds.height > 0))
    throw new RpcProtocolError("UNSUPPORTED", "Gesture reference has empty bounds");

  const times = new Map<number, Frame>();
  function frame(time: number): Frame {
    let next = times.get(time);
    if (!next) {
      next = { time, up: [], segments: [] };
      times.set(time, next);
    }
    return next;
  }
  for (const [index, track] of tracks.entries()) {
    let previous: { time: number; point: Point } | undefined;
    for (const [time, x, y] of track) {
      const position = bounds
        ? { x: bounds.x + x * bounds.width, y: bounds.y + y * bounds.height }
        : { x, y };
      const point = pathPoint(position, screen, quantize);
      if (previous) {
        const { x, y } = previous.point;
        frame(previous.time).segments.push([index, x, y, time, point.x, point.y]);
      }
      previous = { time, point };
    }
    if (previous) frame(previous.time).up.push(index);
  }

  // Reuse IDs before counting arrivals so back-to-back contacts don't inflate the peak.
  const frames = [...times.values()].sort((a, b) => a.time - b.time);
  const ids = new Map<number, number>();
  const free: number[] = [];
  let peak = 0;
  for (const frame of frames) {
    const before = ids.size;
    frame.up = frame.up.map((track) => {
      const id = ids.get(track);
      if (id === undefined) throw new Error("Missing active gesture contact");
      ids.delete(track);
      free.push(id);
      return id;
    });
    for (const segment of frame.segments) {
      const track = segment[0];
      const id = ids.get(track) ?? free.pop() ?? peak++;
      ids.set(track, id);
      segment[0] = id;
    }
    // Without a DOWN or UP, even the end of a stationary segment needs its own MOVE.
    if (!frame.up.length && ids.size === before) frame.moveOnly = true;
  }
  return { action: "gesture", ...(endAction && { endAction }), frames, peak, plannedDurationMs };
}
