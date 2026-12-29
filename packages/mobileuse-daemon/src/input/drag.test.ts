import { expect, it } from "vitest";
import { AdbInput } from "./adb-input.ts";
import { adbError } from "./adb-shell.ts";
import { prepareGesture } from "./input-gesture.ts";
import { SimulatorInput } from "./simulator-input.ts";

const screen = { width: 200, height: 400, rotation: 0 };
const start = {
  shape: { bounds: { x: 20, y: 40, width: 40, height: 40 }, paths: [] },
  window: { x: 0, y: 0, width: 200, height: 400 },
  touchable: true,
  avoid: [],
};
const drag = {
  action: "drag",
  target: { ref: 1 },
  holdMs: 0,
  durationMs: 300,
  pauseMs: 0,
  deadlineMs: 1000,
} as const;
const { quantize } = new AdbInput("adb");

it("preserves both bound endpoints and all three drag timings on both platforms", () => {
  const end = { ...start, shape: { paths: [], bounds: { x: 96, y: 256, width: 48, height: 64 } } };
  const input = { ...drag, end: { ref: 2 }, holdMs: 800, durationMs: 400, pauseMs: 300 };
  for (const display of [new AdbInput("adb"), new SimulatorInput()]) {
    expect(prepareGesture(input, screen, { start, end }, display.quantize)).toEqual({
      action: "drag",
      point: { x: 40, y: 60 },
      end: { x: 120, y: 288 },
      holdMs: 800,
      durationMs: 400,
      pauseMs: 300,
    });
  }
});

it("uses the five exposed pixels and rejects a reference fully covered by the keyboard or system bars", () => {
  const tap = { action: "tap", target: drag.target, deadlineMs: 1000 } as const;
  for (const { quantize } of [new AdbInput("adb"), new SimulatorInput()]) {
    for (const key of ["imeRegions", "systemRegions"]) {
      const prepare = (y: number) =>
        prepareGesture(
          tap,
          {
            ...screen,
            [key]: [{ x: 0, y, width: screen.width, height: screen.height - y }],
          },
          { start },
          quantize,
        );
      expect(prepare(45)).toEqual({ action: "tap", point: { x: 40, y: 42 } });
      expect(() => prepare(40)).toThrow(expect.objectContaining({ code: "NOT_HITTABLE" }));
    }
  }
});

it.each(["swipe", "drag"] as const)(
  "keeps an omitted %s distance on screen and rejects explicit overflow",
  (action) => {
    const path = {
      target: { x: 100, y: 50 },
      direction: "right",
      durationMs: 300,
      deadlineMs: 1000,
    } as const;
    const input = action === "drag" ? { ...drag, ...path } : { ...path, action };
    expect(prepareGesture(input, screen, {}, quantize)).toMatchObject({
      point: path.target,
      end: { x: 199, y: 50 },
    });
    expect(() => prepareGesture({ ...input, distance: 0.5 }, screen, {}, quantize)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGS" }),
    );
  },
);

it("moves from a tap point beyond the source by a fraction of the screen", () => {
  const gesture = prepareGesture(
    { ...drag, direction: "down", distance: 0.25 },
    screen,
    { start },
    quantize,
  );
  expect(gesture).toMatchObject({ point: { x: 40, y: 60 }, end: { x: 40, y: 160 } });
});

it("rejects coincident or out-of-bounds endpoints after device rounding", () => {
  for (const end of [
    { x: 40.000001, y: 60 },
    { x: 199.999999, y: 60 },
  ]) {
    expect(() => prepareGesture({ ...drag, end }, screen, { start }, quantize)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGS" }),
    );
  }
  expect(() =>
    prepareGesture({ ...drag, end: { ref: 2 } }, screen, { start, end: start }, quantize),
  ).toThrow(expect.objectContaining({ code: "INVALID_ARGS" }));
});

it("reports loss of the selected adb transport before drag submission", () => {
  expect(adbError(new Error("adb: no device with transport id '2147483647'")).code).toBe(
    "DISCONNECTED",
  );
});
