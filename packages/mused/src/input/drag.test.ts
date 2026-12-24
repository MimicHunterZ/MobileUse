import { expect, it } from "vitest";
import { AdbInput } from "./adb-input.ts";
import { adbError } from "./adb-shell.ts";
import { prepareGesture } from "./input-gesture.ts";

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
