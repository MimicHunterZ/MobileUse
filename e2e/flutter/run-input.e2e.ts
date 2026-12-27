import { afterAll, expect, it } from "vitest";
import { catalog, checkDiff, ios, mobileuse, open, read, target, via } from "./fixture.ts";

afterAll(() => mobileuse?.close());

// This can be the first cold app launch when run as the only CI smoke.
// The command deadlines and callback assertions are independent of that setup.
it(
  "doubletap distinguishes a double click from two singles and reports interrupted progress",
  checkDoubleTap,
  ios ? 300_000 : undefined,
);

async function checkDoubleTap() {
  const entry = catalog.find((item) => item.id === "doubletap");
  if (!entry) throw new Error("Missing Flutter doubletap scene");
  const { tagged } = await open(entry);
  const ref = `@${tagged("double").id}`;
  // Start with the widely spaced pair. Wait for the app to classify each
  // gesture before sending another at the same point. A delivery receipt
  // alone does not tell us which two contacts Flutter paired.
  const singles = mobileuse(
    "run",
    `return await mobileuse.input.doubletap("${ref}", { interval: 600 })`,
    ...target,
  );
  expect(checkDiff(singles)).toMatchObject({ target: ref, delivery: "sent", via });
  await expect.poll(read).toEqual(["single", "single"]);
  const double = mobileuse(
    "run",
    `return await mobileuse.input.doubletap(${JSON.stringify(singles.point)})`,
    ...target,
  );
  expect(checkDiff(double)).toMatchObject({ point: singles.point, delivery: "sent", via });
  expect(double.ui.baseSnapshotId).toBe(singles.ui.snapshotId);
  await expect.poll(read).toEqual(["single", "single", "double"]);

  const error = mobileuse.error(
    7,
    "run",
    `await mobileuse.input.doubletap("${ref}", { interval: 3000, timeout: "1500ms" })`,
    ...target,
  );
  expect(error.data.commands).toEqual([
    {
      command: "doubletap",
      status: "failed",
      code: "TIMEOUT",
      data: { delivery: "unknown", release: "confirmed", completedTaps: 1 },
    },
  ]);
  await expect.poll(read).toEqual(["single", "single", "double", "single"]);
}
