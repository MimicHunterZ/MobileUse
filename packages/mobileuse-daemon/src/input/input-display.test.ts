import type { InputParams } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { AdbInput } from "./adb-input.ts";
import { checkRegions, checkScreen } from "./input-display.ts";
import { prepareGesture } from "./input-gesture.ts";
import { SimulatorInput } from "./simulator-input.ts";

const screen = { width: 100, height: 200, rotation: 0 };

it("keeps simulator precision when Android quantization moves a later contact outside the display", () => {
  const input = {
    action: "gesture",
    deadlineMs: 10000,
    tracks: [
      [
        [0, 1, 2],
        [100, 3, 4],
      ],
      [
        [50, 5, 6],
        [150, 99.999999, 199.999999],
      ],
    ],
  } satisfies InputParams;
  expect(prepareGesture(input, screen, {}, new SimulatorInput().quantize)).toEqual({
    action: "gesture",
    peak: 2,
    plannedDurationMs: 150,
    frames: [
      { time: 0, up: [], segments: [[0, 1, 2, 100, 3, 4]] },
      { time: 50, up: [], segments: [[1, 5, 6, 150, 99.999999, 199.999999]] },
      { time: 100, up: [0], segments: [] },
      { time: 150, up: [1], segments: [] },
    ],
  });
  expect(() => prepareGesture(input, screen, {}, new AdbInput("adb").quantize)).toThrow(
    expect.objectContaining({ code: "INVALID_ARGS" }),
  );
});

it("rechecks display dimensions, rotation and exclusion regions before delivery", () => {
  for (const change of [{ width: 101 }, { height: 201 }, { rotation: 90 }]) {
    expect(() => checkScreen(screen, { ...screen, ...change })).toThrow(
      expect.objectContaining({ code: "INVALID_ARGS" }),
    );
  }
  for (const key of ["imeRegions", "systemRegions"]) {
    const region = { x: 0, y: 160, width: 100, height: 40 };
    const initial = { ...screen, [key]: [region] };
    checkRegions(initial, structuredClone(initial));
    expect(() => checkRegions(initial, { ...screen, [key]: [{ ...region, y: 159 }] })).toThrow(
      expect.objectContaining({ code: "UNSUPPORTED" }),
    );
  }
});
