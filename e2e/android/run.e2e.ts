import { chmodSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { expect, it } from "vitest";
import {
  APP_ID,
  adb,
  demoApp,
  device,
  flatten,
  fullSnapshot,
  launch,
  mobileuseJson,
  requireNode,
  setupDemo,
} from "./demo.ts";

setupDemo();

it("taps the counter once by reference and shares the resulting baseline with the CLI", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const { pid } = demoApp();
  const downs = () =>
    adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("down "));
  const find = (id: string) =>
    mobileuseJson("find", "--id", `state-counter-${id}`).body.data.matches[0];
  const original = fullSnapshot();
  const button = find("increment");
  const counter = find("current-value");
  expect(counter.text).toBe("当前值：0");
  const before = downs().length;
  const result = mobileuseJson(
    "run",
    `return await mobileuse.input.tap("${button.ref}")`,
    "--app",
    APP_ID,
  );
  expect(result.body).toMatchObject({
    ok: true,
    data: {
      delivery: "sent",
      target: button.ref,
      ui: { kind: "diff", baseSnapshotId: original.snapshotId, changed: expect.any(Object) },
    },
  });
  await expect.poll(() => find("current-value").text).toBe("当前值：1");
  expect(downs()).toHaveLength(before + 1);
  expect(mobileuseJson("tap", counter.ref, "--app", APP_ID).body.data.ui).toMatchObject({
    kind: "diff",
    baseSnapshotId: result.body.data.ui.snapshotId,
  });
});

it("stops at a destroyed reference and retains the first tap's receipt and the failing line", async () => {
  const ref = (text: string) => mobileuseJson("find", text, "--exact").body.data.matches[0].ref;
  await launch([], ".debug.ReferenceTapActivity");
  const stale = ref("First");
  await launch([], ".debug.ReferenceTapActivity");
  const first = ref("First");
  const second = ref("Second");
  const script = [first, stale, second]
    .map((target) => `await mobileuse.input.tap("${target}")`)
    .join("\n");
  const failure = mobileuseJson("run", script);
  expect(failure.code).toBe(3);
  expect(failure.body.error).toMatchObject({
    code: "STALE_REF",
    data: {
      line: 2,
      delivery: "not_sent",
      commands: [
        { command: "tap", status: "succeeded", data: { delivery: "sent", target: first } },
        { command: "tap", status: "failed", code: "STALE_REF", data: { delivery: "not_sent" } },
      ],
    },
  });
  const calls = () => mobileuseJson("find", "Calls").body.data.matches[0].text;
  expect(calls()).toBe("Calls First");
  const caught = mobileuseJson(
    "run",
    `
    try {
      await mobileuse.input.tap("${stale}")
    } catch (error) {
      if (error.code !== "STALE_REF") throw error
    }
    mobileuse.input.tap("${second}")
    return true
  `,
  );
  expect(caught.body).toMatchObject({ ok: true, data: true });
  expect(calls()).toBe("Calls First Second");
  const unhandled = mobileuseJson("run", `mobileuse.input.tap("${stale}"); return 1`);
  expect(unhandled.body.error).toMatchObject({ code: "STALE_REF", data: { delivery: "not_sent" } });
  const typo = mobileuseJson(
    "run",
    `await mobileuse.input.tap("${first}")\nawait mobileuse.input.tpa("${second}")`,
  );
  expect(typo.body.error.data).toMatchObject({
    line: 2,
    name: "TypeError",
    commands: [{ command: "tap", status: "succeeded", data: { delivery: "sent" } }],
  });
  expect(calls()).toBe("Calls First Second First");
});

it("keeps the old baseline when a sent coordinate tap cannot save its observation", async () => {
  await launch([], ".debug.ReferenceTapActivity");
  const original = fullSnapshot();
  const button = requireNode(
    flatten(original.tree).find((node) => node.text === "First"),
    "First",
  );
  const { x, y, width, height } = button.bounds;
  const point = { x: x + Math.floor(width / 2), y: y + Math.floor(height / 2) };
  const directory = dirname(original.snapshotPath);
  const mode = statSync(directory).mode;
  try {
    chmodSync(directory, 0o500);
    const result = mobileuseJson(
      "run",
      `return await mobileuse.input.tap(${JSON.stringify(point)})`,
      "--app",
      APP_ID,
    );
    expect(result.body).toMatchObject({
      ok: true,
      data: { delivery: "sent", point, ui: { kind: "unavailable" } },
    });
  } finally {
    chmodSync(directory, mode);
  }
  expect(mobileuseJson("find", "Calls").body.data.matches[0].text).toBe("Calls First");
  const next = mobileuseJson("tap", `@${button.id}`).body.data;
  expect(next.ui).toMatchObject({ kind: "diff", baseSnapshotId: original.snapshotId });
  expect(mobileuseJson("find", "Calls").body.data.matches[0].text).toBe("Calls First First");
});
