import type { InputParams, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputScreen } from "./input-display.ts";
import { type Box, targetRegions } from "./tap-point.ts";
import type { TargetGeometry } from "./target-resolver.ts";

type Swipe = Extract<InputParams, { action: "swipe" }>;
type Path =
  | Pick<Extract<Swipe, { end: Point }>, "target" | "end">
  | Pick<Extract<Swipe, { direction: string }>, "target" | "direction" | "distance">;
type Span = { from: number; to: number };

function invalid(message: string): never {
  throw new RpcProtocolError("INVALID_ARGS", message);
}

// Join adjacent scanlines before measuring a continuous path through clipped shapes.
function runs(boxes: Box[], vertical: boolean) {
  const lines = new Map<number, Span[]>();
  const sorted = boxes.toSorted((a, b) => (vertical ? a.top - b.top : a.left - b.left));
  for (const { left, right, top, bottom } of sorted) {
    const from = vertical ? top : left;
    const to = vertical ? bottom : right;
    for (let i = vertical ? left : top; i < (vertical ? right : bottom); i++) {
      const line = lines.get(i);
      if (!line) {
        lines.set(i, [{ from, to }]);
        continue;
      }
      const prev = line.at(-1);
      if (prev && prev.to >= from) prev.to = Math.max(prev.to, to);
      else line.push({ from, to });
    }
  }
  return lines;
}

function length(distance: number | undefined, size: number) {
  const value = distance ?? 0.5;
  if (value >= 1) return value;
  // Round the decimal ratio without letting a binary product move it across the half-pixel boundary.
  const [coefficient = "", exponent = "0"] = value.toString().split("e");
  const [whole = "", fraction = ""] = coefficient.split(".");
  const denominator = 10n ** BigInt(fraction.length - Number(exponent));
  const numerator = BigInt(whole + fraction) * BigInt(size);
  const px = Number((2n * numerator + denominator) / (2n * denominator));
  if (!px) invalid("Distance rounds to zero pixels");
  return px;
}

function nodePath(
  target: TargetGeometry,
  screen: InputScreen,
  vertical: boolean,
  sign: number,
  distance: number | undefined,
) {
  const { available, preferred } = targetRegions(target, screen);
  const lines = runs(available, vertical);
  const starts = runs(preferred, vertical);
  let size = 0;
  let low = Infinity;
  let high = -Infinity;
  for (const [i, line] of lines) {
    low = Math.min(low, i);
    high = Math.max(high, i);
    for (const { from, to } of line) size = Math.max(size, to - from);
  }
  const px = length(distance, size);
  if (px >= size) invalid("Swipe distance exceeds the continuous target range");
  let best: { score: number; point: Point; end: Point } | undefined;
  for (const [i, line] of lines) {
    for (const { from, to } of line) {
      const first = from + (sign < 0 ? px : 0);
      const last = to - 1 - (sign > 0 ? px : 0);
      if (last < first) continue;
      const middle = Math.floor((first + last + 1) / 2);
      const at = (v: number) => (vertical ? { x: i, y: v } : { x: v, y: i });
      const consider = (start: number, preferredStart: boolean) => {
        const score =
          Math.min(start - first, last - start) -
          Math.abs(i - (low + high) / 2) +
          (preferredStart ? size + high - low : 0);
        if (!best || score > best.score)
          best = { score, point: at(start), end: at(start + sign * px) };
      };
      consider(middle, false);
      for (const span of starts.get(i) ?? []) {
        const a = Math.max(span.from, first);
        const b = Math.min(span.to - 1, last);
        if (a <= b) consider(Math.floor((a + b + 1) / 2), true);
      }
    }
  }
  if (!best) invalid("No continuous swipe path");
  return { point: best.point, end: best.end };
}

export function swipePath(
  params: Path,
  screen: InputScreen,
  geometry: TargetGeometry | undefined,
  quantize: (p: Point) => Point,
) {
  const { width, height } = screen;
  function checked(p: Point) {
    const q = quantize(p);
    if ([p, q].some(({ x, y }) => !(x >= 0 && y >= 0 && x < width && y < height)))
      invalid(`Path outside ${width}x${height} display`);
    return q;
  }
  const finish = (point: Point, end: Point) => {
    if (point.x === end.x && point.y === end.y)
      invalid("Path endpoints coincide after device rounding");
    return { point, end };
  };
  if ("end" in params) return finish(checked(params.target), checked(params.end));
  const { target, direction, distance } = params;
  const vertical = direction === "up" || direction === "down";
  const sign = direction === "up" || direction === "left" ? -1 : 1;
  if (target !== "center" && "ref" in target) {
    if (!geometry) throw new RpcProtocolError("UNSUPPORTED", "Missing swipe geometry");
    const { point, end } = nodePath(geometry, screen, vertical, sign, distance);
    const a = checked(point),
      b = checked(end);
    if (a.x !== point.x || a.y !== point.y || b.x !== end.x || b.y !== end.y)
      throw new RpcProtocolError("UNSUPPORTED", "Device rounding changed the selected path");
    return finish(a, b);
  }
  const point = checked(
    target === "center" ? { x: Math.floor(width / 2), y: Math.floor(height / 2) } : target,
  );
  const axis = vertical ? "y" : "x";
  const size = vertical ? height : width;
  const dest = point[axis] + sign * length(distance, size);
  const end = checked({
    ...point,
    [axis]: distance === undefined ? Math.max(0, Math.min(size - 1, dest)) : dest,
  });
  if ((end[axis] - point[axis]) * sign <= 0) invalid("No travel in the requested direction");
  return finish(point, end);
}
