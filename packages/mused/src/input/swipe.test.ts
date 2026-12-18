import type { Point } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { AdbInput } from "./adb-input.ts";
import { swipePath } from "./swipe.ts";

const screen = { width: 200, height: 101, rotation: 90 };
const base = { action: "swipe", durationMs: 300, deadlineMs: 1000 } as const;
const centered = { ...base, target: "center", direction: "up" } as const;
const identity = (p: Point) => p;
it("rounds a decimal half pixel up without rounding smaller fractions up", () => {
  const display = { width: 1290, height: 2796, rotation: 0 };
  const swipe = { ...base, target: { x: 451, y: 500 }, direction: "left" } as const;
  expect(() => swipePath({ ...swipe, distance: 0.35 }, display, undefined, identity)).toThrow(
    expect.objectContaining({ code: "INVALID_ARGS" }),
  );
  expect(
    swipePath({ ...swipe, distance: 0.3499999999999999 }, display, undefined, identity),
  ).toEqual({
    point: { x: 451, y: 500 },
    end: { x: 0, y: 500 },
  });
});
it("rounds a decimal half pixel up on a node path", () => {
  const display = { width: 900, height: 100, rotation: 0 };
  const window = { x: 0, y: 0, width: 900, height: 100 };
  const geometry = { window, touchable: true, shape: { bounds: window, paths: [] }, avoid: [] };
  const swipe = { ...base, target: { ref: 1 }, direction: "right", distance: 0.565 } as const;
  const { point, end } = swipePath(swipe, display, geometry, identity);
  expect(end.x - point.x).toBe(509);
});
it.each([
  ["up", 100, 0],
  ["down", 100, 100],
  ["left", 0, 50],
  ["right", 199, 50],
] as const)("keeps the default %s path on a rotated screen", (direction, x, y) => {
  expect(swipePath({ ...centered, direction }, screen, undefined, identity)).toEqual({
    point: { x: 100, y: 50 },
    end: { x, y },
  });
});
it("preserves explicit starts, pixels, fractions and diagonal endpoints", () => {
  const target = { x: 17.25, y: 70 };
  const end = { x: 199, y: 1 };
  expect(swipePath({ ...base, target, end }, screen, undefined, identity)).toEqual({
    point: target,
    end,
  });
  for (const distance of [51, 0.5]) {
    expect(swipePath({ ...centered, target, distance }, screen, undefined, identity)).toEqual({
      point: target,
      end: { x: 17.25, y: 19 },
    });
  }
});
it("rejects overflow, zero travel and rounding beyond the Android viewport", () => {
  const adb = new AdbInput("adb");
  for (const params of [
    { ...centered, direction: "right" as const, target: { x: 199.5, y: 10 } },
    { ...centered, distance: 51 },
    { ...centered, distance: 0.001 },
    { ...centered, target: { x: 15, y: 0 } },
    { ...base, target: { x: 199, y: 50 }, end: { x: 199.999999, y: 50 } },
    { ...base, target: { x: 199, y: 50 }, end: { x: 199.000001, y: 50 } },
  ]) {
    expect(() => swipePath(params, screen, undefined, adb.quantize)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGS" }),
    );
  }
});
it("keeps the entire node path clear of system regions while avoiding child starts", () => {
  const window = { x: 0, y: 0, width: 200, height: 101 };
  const geometry = {
    window,
    touchable: true,
    shape: { bounds: window, paths: [] },
    avoid: [{ bounds: { x: 40, y: 0, width: 120, height: 101 }, paths: [] }],
  };
  const display = { ...screen, imeRegions: [{ x: 0, y: 60, width: 200, height: 1 }] };
  const swipe = { ...centered, target: { ref: 1 } };
  const { point, end } = swipePath(swipe, display, geometry, identity);
  expect(point.x < 40 || point.x >= 160).toBe(true);
  expect(point.y).toBeLessThan(60);
  expect(end).toEqual({ x: point.x, y: point.y - 30 });
  expect(() => swipePath({ ...swipe, distance: 60 }, display, geometry, identity)).toThrow(
    /continuous/,
  );
});
it("interrupts an active input on lock expiry and permits a new owner", async () => {
  const locks = new LockManager();
  const { lockId } = locks.acquire("d", { ttlMs: 40 });
  let stop: () => void = () => {};
  const lost = new Promise<Error>((resolve) => {
    stop = locks.watchInput(lockId, resolve);
  });
  expect(await lost).toMatchObject({ code: "LOCK_REQUIRED" });
  stop();
  expect(locks.acquire("d").lockId).not.toBe(lockId);
});
