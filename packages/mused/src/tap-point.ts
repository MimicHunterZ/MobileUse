import type { HitPath, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputScreen } from "./input-router.ts";
import type { TargetGeometry, TouchShape } from "./target-resolver.ts";

interface Box {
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

function edges(path: HitPath) {
  const lines: [Point, Point][] = [];
  let start: Point | undefined;
  let last: Point | undefined;
  for (const { verb, coords } of path.elements) {
    if (verb === "C" || verb === "Q")
      throw new RpcProtocolError("UNSUPPORTED", "Curved touch path");
    if (verb === "Z") {
      if (start && last) lines.push([last, start]);
      last = start;
      continue;
    }
    const [x, y] = coords;
    if (x === undefined || y === undefined || (verb === "L" && !last)) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid touch path");
    }
    const point = { x, y };
    if (verb === "M") {
      if (start && last) lines.push([last, start]);
      start = point;
    } else if (last) lines.push([last, point]);
    last = point;
  }
  if (start && last) lines.push([last, start]);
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
        for (const [a, b] of lines) {
          if (y < Math.min(a.y, b.y) || y >= Math.max(a.y, b.y)) continue;
          hits.push({ x: a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y), step: b.y > a.y ? 1 : -1 });
        }
        let winding = 0;
        let previous = part.left;
        for (const { x, step } of hits.sort((a, b) => a.x - b.x)) {
          const left = Math.max(previous, part.left);
          const right = Math.min(Math.ceil(x), part.right);
          if (left < right && (path.evenOdd ? winding % 2 !== 0 : winding !== 0)) {
            next.push({ left, right, top: y, bottom: y + 1 });
          }
          previous = Math.ceil(x);
          winding += step;
        }
      }
    }
    region = next;
  }
  return region;
}

function center(box: Box): Point {
  return { x: Math.floor((box.left + box.right) / 2), y: Math.floor((box.top + box.bottom) / 2) };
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
  return center(best);
}

function applyWindows(target: TargetGeometry, screen: InputScreen, valid: Box[]) {
  const windows = screen.appWindows;
  if (!windows) {
    if (target.modal)
      throw new RpcProtocolError("NOT_HITTABLE", "Blocked by a captured modal window");
    return exclude(valid, target.windows.map(pixels));
  }
  const matches = windows.filter(
    ({ frame }) =>
      frame.x === target.window.x &&
      frame.y === target.window.y &&
      frame.width === target.window.width &&
      frame.height === target.window.height,
  );
  const owner = matches[0];
  if (!owner || matches.length !== 1) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "Cannot match the captured window to a unique input frame",
    );
  }
  const above = windows.slice(0, windows.indexOf(owner));
  if (above.some((w) => w.modal))
    throw new RpcProtocolError("NOT_HITTABLE", "Blocked by a focused modal window");
  const inside = owner.regions.flatMap((rect) =>
    valid.map((box) => intersect(box, pixels(rect))).filter(nonempty),
  );
  if (!inside.length)
    throw new RpcProtocolError("NOT_HITTABLE", "Window touch region excludes target");
  return exclude(
    inside,
    above.flatMap((w) => w.regions.map(pixels)),
  );
}

export function selectTapPoint(
  target: TargetGeometry,
  screen: InputScreen,
  quantize: (point: Point) => Point,
): Point {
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
  const valid = applyWindows(target, screen, available);
  if (!valid.length)
    throw new RpcProtocolError("UNSUPPORTED", "No clear point outside other windows");
  const preferred = exclude(
    valid,
    target.avoid.flatMap((shape) => shapeRegion(shape, intersect(bounds, limit))),
  );
  const region = preferred.length ? preferred : valid;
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
