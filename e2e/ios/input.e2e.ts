import { beforeAll, test } from "vitest";
import { run } from "./fixture.ts";
import { device, install } from "./host.ts";
import { references, verifyInput } from "./tap.ts";

beforeAll(() => {
  install(device, "Geometry");
});
test.each(["LegacyGeometry", "Geometry"])(
  "%s reference taps, clipping and keyboard",
  (host) =>
    run(host, ["-referenceTaps", "YES"], (s) => references(device, s, host === "LegacyGeometry")),
  300000,
);
test("screen rotation, helper recovery and transport", () => verifyInput("rotation"), 180000);
