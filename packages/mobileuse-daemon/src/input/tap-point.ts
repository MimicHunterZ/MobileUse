import type { HitPath, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputScreen } from "./input-display.ts";
import type { TargetGeometry, TouchShape } from "./target-resolver.ts";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function pixels({ x, y, width, height }: Rect): Box {
  return {
    left: Math.ceil(x),
    top: Math.ceil(y),
    right: Math.ceil(x + width),
    bottom: Math.ceil(y + height),
  };
}

function nonempty(box: Box) {
  return box.left < box.right && box.top < box.bottom;
}

function intersect(a: Box, b: Box): Box {
  return {
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

function exclude(region: Box[], obstacles: Box[]): Box[] {
  for (const obstacle of obstacles) {
    const next: Box[] = [];
    for (const box of region) {
      const overlap = intersect(box, obstacle);
      if (!nonempty(overlap)) {
        next.push(box);
        continue;
      }
      const { left, top, right, bottom } = overlap;
      if (box.top < top) next.push({ ...box, bottom: top });
      if (bottom < box.bottom) next.push({ ...box, top: bottom });
      if (box.left < left) next.push({ left: box.left, top, right: left, bottom });
      if (right < box.right) next.push({ left: right, top, right: box.right, bottom });
    }
    region = next;
    if (!region.length) break;
  }
  return region;
}

interface Edge {
  low: number;
  high: number;
  step: number;
  xAt(y: number): number;
}

function bezier(a: number, b: number, c: number, d?: number) {
  const p = d === undefined ? 0 : d - 3 * c + 3 * b - a;
  const q = (d === undefined ? 1 : 3) * (a - 2 * b + c);
  const r = (d === undefined ? 2 : 3) * (b - a);
  const at = (t: number) => (t === 1 ? (d ?? c) : ((p * t + q) * t + r) * t + a);
  return { p, q, r, at };
}

function addCurve(lines: Edge[], start: Point, coords: number[]) {
  const [x1, y1, x2, y2, x3, y3] = coords;
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined)
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing curve control point");
  const x = bezier(start.x, x1, x2, x3);
  // Cancellation near x=0 can leave an error proportional to the control points.
  const error =
    8 * Number.EPSILON * Math.max(Math.abs(start.x), Math.abs(x1), Math.abs(x2), Math.abs(x3 ?? 0));
  function crossing(t: number) {
    const value = x.at(t);
    const nearest = Math.round(value);
    return Math.abs(value - nearest) <= error ? nearest : value;
  }
  // Compare offsets so a large screen translation cannot round a trial value to the row.
  const {
    p,
    q,
    r,
    at: y,
  } = bezier(0, y1 - start.y, y2 - start.y, y3 === undefined ? undefined : y3 - start.y);
  // Split at vertical extrema so every span crosses a scanline at most once.
  // For a nearly quadratic cubic, subtracting two similar values loses the finite root.
  const delta = Math.sqrt(q * q - 3 * p * r);
  const numerator = q < 0 ? -q + delta : -q - delta;
  const extrema = p === 0 ? [-r / (2 * q)] : [numerator / (3 * p), r / numerator];
  const cuts = extrema.filter((t) => t > 0 && t < 1).sort((a, b) => a - b);
  let from = 0;
  for (const to of [...cuts, 1]) {
    const a = from;
    from = to;
    const startY = y(a);
    const endY = y(to);
    if (startY === endY) continue;
    const rising = startY < endY;
    lines.push({
      low: start.y + Math.min(startY, endY),
      high: start.y + Math.max(startY, endY),
      step: rising ? 1 : -1,
      xAt(screenY) {
        const row = screenY - start.y;
        let left = a;
        let right = to;
        if (row === startY) return crossing(a);
        if (row === endY) return crossing(to);
        while (true) {
          const mid = (left + right) / 2;
          const value = y(mid);
          if (mid === left || mid === right || value === row) return crossing(mid);
          if (rising ? value < row : value > row) left = mid;
          else right = mid;
        }
      },
    });
  }
}

function edges(path: HitPath) {
  const lines: Edge[] = [];
  function line(a: Point, b: Point) {
    if (a.y === b.y) return;
    lines.push({
      low: Math.min(a.y, b.y),
      high: Math.max(a.y, b.y),
      step: b.y > a.y ? 1 : -1,
      xAt: (y) => a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y),
    });
  }
  let start: Point | undefined;
  let last: Point | undefined;
  for (const { verb, coords } of path.elements) {
    if (verb === "Z") {
      if (start && last) line(last, start);
      last = start;
      continue;
    }
    const x = coords.at(-2);
    const y = coords.at(-1);
    if (x === undefined || y === undefined || (verb !== "M" && !last)) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid touch path");
    }
    const point = { x, y };
    if (verb === "M") {
      if (start && last) line(last, start);
      start = point;
    } else if (last) {
      if (verb === "L") line(last, point);
      else addCurve(lines, last, coords);
    }
    last = point;
  }
  if (start && last) line(last, start);
  return lines;
}

function shapeRegion(shape: TouchShape, limit: Box): Box[] {
  let box = intersect(pixels(shape.bounds), limit);
  if (shape.clip) box = intersect(box, pixels(shape.clip));
  for (const path of shape.paths) box = intersect(box, pixels(path.clip));
  if (!nonempty(box)) return [];
  let region = [box];
  for (const path of shape.paths) {
    const lines = edges(path);
    const next: Box[] = [];
    for (const part of region) {
      for (let y = part.top; y < part.bottom; y++) {
        const hits: { x: number; step: number }[] = [];
        for (const edge of lines) {
          if (y >= edge.low && y < edge.high) hits.push({ x: edge.xAt(y), step: edge.step });
        }
        let winding = 0;
        let previous = part.left;
        for (const { x, step } of hits.sort((a, b) => a.x - b.x)) {
          const left = Math.max(previous, part.left);
          const boundary = Math.ceil(x);
          const right = Math.min(boundary, part.right);
          if (left < right && (path.evenOdd ? winding % 2 !== 0 : winding !== 0)) {
            next.push({ left, right, top: y, bottom: y + 1 });
          }
          previous = boundary;
          winding += step;
        }
      }
    }
    region = next;
  }
  return region;
}

function avoidShapes(region: Box[], shapes: TouchShape[], limit: Box): Box[] {
  const rows = new Map<number, Box[]>();
  for (const shape of shapes) {
    const obstacles = shapeRegion(shape, limit);
    if (!shape.paths.length) {
      region = exclude(region, obstacles);
      if (!region.length) return region;
      continue;
    }
    for (const obstacle of obstacles) {
      const row = rows.get(obstacle.top);
      if (row) row.push(obstacle);
      else rows.set(obstacle.top, [obstacle]);
    }
  }
  if (!rows.size) return region;
  const exposed: Box[] = [];
  for (const box of region) {
    for (let top = box.top; top < box.bottom; top++) {
      const row = { ...box, top, bottom: top + 1 };
      const blockers = rows.get(top);
      if (blockers) exposed.push(...exclude([row], blockers));
      else exposed.push(row);
    }
  }
  return exposed;
}

function center(box: Box): Point {
  return { x: Math.floor((box.left + box.right) / 2), y: Math.floor((box.top + box.bottom) / 2) };
}

// A long scanline next to a curve may be only one pixel away from the blocker.
function widestInterior(region: Box[], bounds: Box, best: Box): Point {
  let previous = new Uint32Array(bounds.right - bounds.left + 1);
  let current = new Uint32Array(previous.length);
  let size = 1;
  let point = center(best);
  let row = bounds.top;
  for (const { top, left, right } of region.sort((a, b) => a.top - b.top || a.left - b.left)) {
    if (top !== row) {
      [previous, current] = [current, previous];
      if (top > row + 1) previous.fill(0);
      current.fill(0);
      row = top;
    }
    for (let x = left; x < right; x++) {
      const i = x - bounds.left + 1;
      const side = 1 + Math.min(previous[i - 1] ?? 0, previous[i] ?? 0, current[i - 1] ?? 0);
      current[i] = side;
      if (side <= size) continue;
      size = side;
      const offset = Math.floor((side - 1) / 2);
      point = { x: x - offset, y: top - offset };
    }
  }
  return point;
}

function interior(region: Box[], preferCenter: boolean): Point {
  let best: Box | undefined;
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  let span = 0;
  let area = 0;
  for (const box of region) {
    bounds.left = Math.min(box.left, bounds.left);
    bounds.top = Math.min(box.top, bounds.top);
    bounds.right = Math.max(box.right, bounds.right);
    bounds.bottom = Math.max(box.bottom, bounds.bottom);
    const w = box.right - box.left;
    const h = box.bottom - box.top;
    const size = Math.min(w, h);
    if (size > span || (size === span && w * h > area)) {
      best = box;
      span = size;
      area = w * h;
    }
  }
  if (!best) throw new RpcProtocolError("UNSUPPORTED", "No verified interior point");
  if (region.length === 1) return center(best);
  const { x, y } = center(bounds);
  const r = preferCenter ? 0 : Math.floor(span / 2) + 1;
  if (!exclude([{ left: x - r, top: y - r, right: x + r + 1, bottom: y + r + 1 }], region).length)
    return { x, y };
  return span === 1 && region.every((box) => box.bottom === box.top + 1)
    ? widestInterior(region, bounds, best)
    : center(best);
}

export function targetRegions(target: TargetGeometry, screen: InputScreen) {
  const bounds = pixels(target.shape.bounds);
  const window = pixels(target.window);
  if (!nonempty(bounds) || !nonempty(window)) {
    throw new RpcProtocolError("UNSUPPORTED", "Missing usable target or window bounds");
  }
  const limit = intersect(window, { left: 0, top: 0, right: screen.width, bottom: screen.height });
  const visible = shapeRegion(target.shape, limit);
  if (!visible.length) {
    if (target.shape.paths.length)
      throw new RpcProtocolError("UNSUPPORTED", "No verified pixel inside the transformed target");
    throw new RpcProtocolError("OFFSCREEN", "Outside the captured window or display");
  }
  if (!target.touchable) throw new RpcProtocolError("NOT_HITTABLE", "Window is not touchable");
  const system = exclude(visible, (screen.systemRegions ?? []).map(pixels));
  if (!system.length) throw new RpcProtocolError("NOT_HITTABLE", "System bars cover the target");
  const available = exclude(system, (screen.imeRegions ?? []).map(pixels));
  if (!available.length) throw new RpcProtocolError("NOT_HITTABLE", "Keyboard covers the target");
  const exposed = target.remaining
    ? target.remaining.flatMap((rect) => {
        const cell = pixels(rect);
        return available.map((box) => intersect(box, cell)).filter(nonempty);
      })
    : available;
  const preferred = avoidShapes(exposed, target.avoid, intersect(bounds, limit));
  return { available, preferred };
}

export function selectTapPoint(
  target: TargetGeometry,
  screen: InputScreen,
  quantize: (point: Point) => Point,
): Point {
  const { available, preferred } = targetRegions(target, screen);
  const region = preferred.length ? preferred : available;
  const point = quantize(interior(region, !preferred.length));
  if (
    !region.some(
      (box) =>
        box.left <= point.x && point.x < box.right && box.top <= point.y && point.y < box.bottom,
    )
  ) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "Device rounding moved the tap outside its selected region",
    );
  }
  return point;
}
