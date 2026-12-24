import { expect, it } from "vitest";
import { APP_ID, adb, demoApp, device, fullSnapshot, launch, museJson, setupDemo } from "./demo.ts";

setupDemo();

it("taps the counter once by reference and shares the resulting baseline with the CLI", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const { pid } = demoApp();
  const downs = () =>
    adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("down "));
  const find = (id: string) => museJson("find", "--id", `state-counter-${id}`).body.data.matches[0];
  const original = fullSnapshot();
  const button = find("increment");
  const counter = find("current-value");
  expect(counter.text).toBe("当前值：0");
  const before = downs().length;
  const result = museJson("run", `return await muse.input.tap("${button.ref}")`, "--app", APP_ID);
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
  expect(museJson("tap", counter.ref, "--app", APP_ID).body.data.ui).toMatchObject({
    kind: "diff",
    baseSnapshotId: result.body.data.ui.snapshotId,
  });
});
