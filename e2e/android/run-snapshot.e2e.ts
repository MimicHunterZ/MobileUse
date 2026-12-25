import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assert, expect, it } from "vitest";
import { adb, demoApp, device, launch, mobileuseJson, setupDemo } from "./demo.ts";

setupDemo();

it("uses a count-only script's single global capture as the baseline for a later CLI tap", async () => {
  const prop = "debug.mobileuse.perf";
  const previous = adb(device, "shell", "getprop", prop).trim();
  try {
    adb(device, "shell", "setprop", prop, "1");
    await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
    const { pid } = demoApp();
    const requests = () =>
      adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "MobileUsePerf:I")
        .split(/\r?\n/)
        .filter((line) => line.startsWith("rpc id="));
    const value = mobileuseJson("find", "--id", "state-counter-current-value").body.data;
    const directory = dirname(value.snapshotPath);
    const before = new Set(readdirSync(directory));
    await expect.poll(requests).toHaveLength(1);
    const count = mobileuseJson(
      "run",
      `
      const s = await mobileuse.tree()
      const buttons = s.find({testId: "state-counter-increment"})
      const values = s.find({testId: "state-counter-current-value"})
      const labels = s.find({text: "递增", exact: true})
      return buttons.length + values.length + labels.length
    `,
    );
    expect(count.body).toMatchObject({ ok: true, data: 3 });
    await expect.poll(requests).toHaveLength(2);
    const files = readdirSync(directory).filter((name) => !before.has(name));
    expect(files).toHaveLength(1);
    const [file] = files;
    assert(file);
    const { snapshotId } = JSON.parse(readFileSync(join(directory, file), "utf8"));
    const queries = mobileuseJson(
      "run",
      `
      const s = await mobileuse.tree({ref: "${value.matches[0].ref}"})
      const {matches} = await mobileuse.find({testId: "state-counter-increment"})
      return {value: s.find({text:"当前值：0",exact:true}), matches}
    `,
    );
    expect(queries.body).toMatchObject({
      ok: true,
      data: { value: [{ ref: value.matches[0].ref }], matches: [{ ref: expect.any(String) }] },
    });
    await expect.poll(requests).toHaveLength(4);
    const tapped = mobileuseJson("tap", queries.body.data.matches[0].ref);
    expect(tapped.body.data.ui).toMatchObject({ kind: "diff", baseSnapshotId: snapshotId });
    await expect
      .poll(
        () =>
          mobileuseJson("find", "--id", "state-counter-current-value").body.data.matches[0].text,
      )
      .toBe("当前值：1");
  } finally {
    adb(device, "shell", "setprop", prop, previous || "''");
  }
});

it("keeps the old snapshot searchable after a tap and a fresh query", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const result = mobileuseJson(
    "run",
    `
    const s = await mobileuse.tree()
    const [button] = s.find({testId: "state-counter-increment"})
    const counter = {testId: "state-counter-current-value"}
    await mobileuse.input.tap(button.ref)
    let live = await mobileuse.find(counter)
    const deadline = Date.now() + 5000
    while (live.matches[0]?.text !== "当前值：1" && Date.now() < deadline) {
      live = await mobileuse.find(counter)
    }
    return {before: s.find(counter), after: live.matches, original: s.snapshotId, latest: live.snapshotId}
  `,
  );
  expect(result.body).toMatchObject({
    ok: true,
    data: { before: [{ text: "当前值：0" }], after: [{ text: "当前值：1" }] },
  });
  expect(result.body.data.original).not.toEqual(result.body.data.latest);
});
