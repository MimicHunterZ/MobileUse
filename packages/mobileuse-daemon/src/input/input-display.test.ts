import { expect, it } from "vitest";
import { AdbInput } from "./adb-input.ts";
import { pathPoint } from "./input-display.ts";
import { SimulatorInput } from "./simulator-input.ts";

it("keeps simulator precision where Android float conversion crosses the last pixel", () => {
  const screen = { width: 100, height: 200, rotation: 0 };
  const point = { x: 99.999999, y: 199.999999 };
  expect(pathPoint(point, screen, new SimulatorInput().quantize)).toEqual(point);
  expect(() => pathPoint(point, screen, new AdbInput("adb").quantize)).toThrow(
    expect.objectContaining({ code: "INVALID_ARGS" }),
  );
});
