import { afterAll, expect, it } from "vitest";
import { catalog, checkDiff, mobileuse, open, read, target, via } from "./fixture.ts";

afterAll(() => mobileuse?.close());

function scene(id: string) {
  const entry = catalog.find((item) => item.id === id);
  if (!entry) throw new Error(`Unknown Flutter scene: ${id}`);
  return open(entry);
}

it("doubletap distinguishes a double click from two singles and reports interrupted progress", async () => {
  const { tagged } = await scene("doubletap");
  const ref = `@${tagged("double").id}`;
  const [first, second] = mobileuse(
    "run",
    `const first = await mobileuse.input.doubletap("${ref}")
    return [first, await mobileuse.input.doubletap(first.point, { interval: 600 })]`,
    ...target,
  );
  expect(checkDiff(first)).toMatchObject({ target: ref, delivery: "sent", via });
  expect(checkDiff(second)).toMatchObject({ point: first.point, delivery: "sent", via });
  await expect.poll(read).toEqual(["double", "single", "single"]);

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
      data: {
        delivery: "unknown",
        release: "confirmed",
        completedTaps: 1,
        logs: expect.objectContaining({ cursor: expect.any(String) }),
      },
    },
  ]);
  await expect.poll(read).toEqual(["double", "single", "single", "single"]);
});

it("longpress uses milliseconds for the default duration and an explicit duration", async () => {
  const { tagged } = await scene("longpress");
  const ref = `@${tagged("press").id}`;
  const [first, second] = mobileuse(
    "run",
    `const first = await mobileuse.input.longpress("${ref}")
    return [first, await mobileuse.input.longpress(first.point, { duration: 800 })]`,
    ...target,
  );
  expect(checkDiff(first)).toMatchObject({ target: ref, delivery: "sent", via });
  expect(checkDiff(second)).toMatchObject({ point: first.point, delivery: "sent", via });
  await expect.poll(read).toHaveLength(6);
  const lines = read();
  for (const [offset, duration] of [
    [0, 1000],
    [3, 800],
  ] as const) {
    const events = lines.slice(offset, offset + 3);
    expect(events).toContain("long");
    const elapsed = time(events, "up") - time(events, "down");
    expect(elapsed).toBeGreaterThanOrEqual(duration - 20);
    expect(elapsed).toBeLessThanOrEqual(duration + 150);
  }
});

function time(lines: string[], event: string) {
  return Number(lines.find((line) => line.startsWith(`${event} `))?.split(" ")[1]);
}

it("swipe supports directions from coordinates, references and the center, and explicit endpoints", async () => {
  const { tagged } = await scene("swipe");
  const ref = `@${tagged("item-1").id}`;
  const [horizontal, reverse, vertical] = mobileuse(
    "run",
    `const { point } = await mobileuse.input.tap("${ref}")
    const horizontal = await mobileuse.input.swipe(point, "right", { distance: 0.25 })
    const reverse = await mobileuse.input.swipe(horizontal.end, point, { duration: 400 })
    const vertical = await mobileuse.input.swipe("${ref}", "up")
    return [horizontal, reverse, vertical]`,
    ...target,
  );
  for (const receipt of [horizontal, reverse, vertical])
    expect(checkDiff(receipt)).toMatchObject({ delivery: "sent", via });
  expect(horizontal.end.x).toBeGreaterThan(horizontal.point.x);
  expect(reverse).toMatchObject({ point: horizontal.end, end: horizontal.point });
  expect(vertical.target).toBe(ref);
  expect(vertical.point.y).toBeGreaterThan(vertical.end.y);
  const horizontalEvents = ["tap 1", "horizontal 1", "horizontal 1"];
  const offset = expect.stringMatching(/^offset /);
  await expect.poll(read, { timeout: 5000 }).toEqual([...horizontalEvents, offset]);
  const first = Number(read()[3]?.split(" ")[1]);
  expect(first).toBeGreaterThan(0);

  const center = mobileuse(
    "run",
    'return await mobileuse.input.swipe("up", { distance: 120 })',
    ...target,
  );
  expect(checkDiff(center)).toMatchObject({ delivery: "sent", via });
  expect(center.point.y - center.end.y).toBe(120);
  await expect.poll(read, { timeout: 5000 }).toEqual([...horizontalEvents, offset, offset]);
  expect(Number(read()[4]?.split(" ")[1])).toBeGreaterThan(first);
});

it("drag reports both targets and distinguishes a held drag from an ordinary drag", async () => {
  const { tagged, text } = await scene("drag");
  const start = `@${tagged("source").id}`;
  const end = `@${text("Destination").id}`;
  const [held, normal, directional] = mobileuse(
    "run",
    `const held = await mobileuse.input.drag("${start}", "${end}", { hold: 800, duration: 400, pause: 300 })
    const normal = await mobileuse.input.drag(held.point, "${end}")
    const directional = await mobileuse.input.drag("${start}", "down", { distance: 120 })
    return [held, normal, directional]`,
    ...target,
  );
  expect(checkDiff(held)).toMatchObject({ delivery: "sent", via, target: start, endTarget: end });
  expect(checkDiff(normal)).toMatchObject({
    delivery: "sent",
    via,
    point: held.point,
    endTarget: end,
  });
  expect(checkDiff(directional)).toMatchObject({ delivery: "sent", via, target: start });
  expect(directional.end.y - directional.point.y).toBe(120);
  await expect.poll(() => read().filter((line) => line.startsWith("up "))).toHaveLength(3);
  const lines = read();
  expect(lines.filter((line) => !line.includes(" "))).toEqual(["held", "dragged", "dragged"]);
  const elapsed = time(lines, "up") - time(lines, "down");
  expect(elapsed).toBeGreaterThanOrEqual(1470);
  expect(elapsed).toBeLessThanOrEqual(1700);
});
