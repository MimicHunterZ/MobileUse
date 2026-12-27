import { expect, it } from "vitest";
import { APP_ID, adb, demoApp, device, launch, mobileuseJson, setupDemo } from "./demo.ts";

setupDemo();

// A resumed activity can report foreground while a system window owns input.
// Check WindowManager before sending any taps. Never retry a sent operation.
async function launchFocused(activity: string, args: string[] = []) {
  await launch(args, activity);
  await expect
    .poll(() => adb(device, "shell", "dumpsys window | grep mCurrentFocus= || true").trim(), {
      timeout: 15_000,
      interval: 250,
    })
    .toContain(activity);
}

it("taps the counter once by reference and shares the resulting baseline with the CLI", async () => {
  await launchFocused(".debug.CaseScenarioActivity", ["--es", "scene", "state/counter"]);
  const { pid } = demoApp();
  const downs = () =>
    adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("down "));
  const find = (id: string) =>
    mobileuseJson("find", "--id", `state-counter-${id}`).body.data.matches[0];
  const counter = find("current-value");
  expect(counter.text).toBe("当前值：0");
  const before = downs().length;
  const result = mobileuseJson(
    "run",
    `
    const s = await mobileuse.tree()
    const [button] = s.find({testId: "state-counter-increment"})
    const counter = {testId: "state-counter-current-value"}
    const receipt = await mobileuse.input.tap(button.ref)
    let live = await mobileuse.find(counter)
    const deadline = Date.now() + 5000
    while (live.matches[0]?.text !== "当前值：1" && Date.now() < deadline) {
      live = await mobileuse.find(counter)
    }
    return {receipt, button: button.ref, before: s.find(counter), after: live.matches, original: s.snapshotId, latest: live.snapshotId}
  `,
    "--app",
    APP_ID,
  );
  const touches = downs().slice(before);
  expect(result.body, `Application down events: ${JSON.stringify(touches)}`).toMatchObject({
    ok: true,
    data: {
      before: [{ text: "当前值：0" }],
      after: [{ text: "当前值：1" }],
    },
  });
  const { receipt, button, original, latest } = result.body.data;
  expect(latest).not.toBe(original);
  expect(receipt).toMatchObject({
    delivery: "sent",
    target: button,
    ui: { kind: "diff", baseSnapshotId: original, changed: expect.any(Object) },
  });
  await expect.poll(() => find("current-value").text).toBe("当前值：1");
  expect(downs()).toHaveLength(before + 1);
  expect(mobileuseJson("tap", counter.ref, "--app", APP_ID).body.data.ui).toMatchObject({
    kind: "diff",
    baseSnapshotId: receipt.ui.snapshotId,
  });
});

it("stops at a destroyed reference and retains the first tap's receipt and the failing line", async () => {
  const ref = (text: string) => mobileuseJson("find", text, "--exact").body.data.matches[0].ref;
  await launchFocused(".debug.ReferenceTapActivity");
  const stale = ref("First");
  await launchFocused(".debug.ReferenceTapActivity");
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
