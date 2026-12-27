import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { assert, expect, it } from "vitest";
import { deleteAndSubmit } from "../input.ts";
import {
  APP_ID,
  adb,
  cli,
  demoApp,
  device,
  flatten,
  fullSnapshot,
  launch,
  mobileuse,
  mobileuseJson,
  requireNode,
  setupDemo,
} from "./demo.ts";

setupDemo();

function refByText(nodes: ReturnType<typeof flatten>, text: string) {
  const node = requireNode(
    nodes.find((item) => item.text === text),
    text,
  );
  return `@${node.id}`;
}

it("reports changes since the last complete tree even after a field-only query", async () => {
  await launch(["--es", "scene", "keys"], ".debug.TapAreaActivity");
  const original = fullSnapshot();
  const field = requireNode(
    flatten(original.tree).find((n) => n.text === "Draft"),
    "Draft",
  );
  expect(field.state?.focused).toBe(true);
  for (const [code, ...args] of [
    ["NOT_FOUND", "--app", `${APP_ID}:0`],
    ["INVALID_ARGS", "--device", "other-device"],
    ["INVALID_ARGS", "@1"],
    ["LOCK_REQUIRED", "--lock", "invalid"],
  ]) {
    expect(mobileuseJson("key", "DELETE", ...args).body.error).toMatchObject({
      code,
      data: { delivery: "not_sent" },
    });
  }
  expect(mobileuseJson("key", "DELETE").body.data).toEqual({
    deviceId: device,
    key: "DELETE",
    via: "adb",
    delivery: "sent",
  });
  const ref = `@${field.id}`;
  const current = mobileuseJson("tree", ref, "--full", "--format", "json").body.data;
  expect(current.snapshotId).not.toBe(original.snapshotId);
  expect(current.tree).toMatchObject([{ id: field.id, text: "Draf" }]);
  expect(mobileuseJson("key", "ENTER", "--app", APP_ID).body.data).toMatchObject({
    deviceId: device,
    key: "ENTER",
    via: "adb",
    delivery: "sent",
    ui: { kind: "diff", baseSnapshotId: original.snapshotId, changed: { [ref]: { text: "Draf" } } },
  });
  const nodes = flatten(fullSnapshot().tree);
  expect(nodes.map((n) => n.text)).toEqual(expect.arrayContaining(["Draf", "Calls submit:Draf"]));
});

it("dismisses the foreground dialog with BACK", async () => {
  await launch(["--ez", "show_dialog", "true"]);
  const texts = () => flatten(fullSnapshot().tree).map((n) => n.text);
  await expect.poll(texts).toContain("确认操作");
  expect(mobileuseJson("key", "BACK", "--app", APP_ID).body.data).toMatchObject({
    ui: { kind: "diff" },
    deviceId: device,
    key: "BACK",
    via: "adb",
    delivery: "sent",
  });
  await expect.poll(texts).not.toContain("确认操作");
  expect(texts()).toContain("alice");
});

it("refreshes script queries after an ordinary CLI tap without changing the saved snapshot", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const counter = () =>
    mobileuseJson("run", 'return await mobileuse.find({ testId: "state-counter-current-value" })')
      .body.data;
  const first = counter();
  expect(first.matches).toMatchObject([{ text: "当前值：0" }]);
  const saved = readFileSync(first.snapshotPath, "utf8");
  const increment = mobileuseJson("find", "--id", "state-counter-increment").body.data.matches;
  expect(increment).toHaveLength(1);
  expect(mobileuseJson("tap", increment[0].ref).body.data.delivery).toBe("sent");
  await expect.poll(counter).toMatchObject({
    snapshotId: expect.not.stringMatching(new RegExp(`^${first.snapshotId}$`)),
    matches: [{ ref: first.matches[0].ref, text: "当前值：1" }],
  });
  expect(readFileSync(first.snapshotPath, "utf8")).toBe(saved);
});

function counterDowns(pid: number) {
  return () =>
    adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("down "));
}

it("delivers tap and doubletap and reads live counter updates through the same reference", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const { pid, target } = demoApp();
  const downs = counterDowns(pid);
  const original = fullSnapshot();
  const file = readFileSync(original.snapshotPath, "utf8");
  const counter = () => mobileuseJson("find", "--id", "state-counter-current-value").body.data;
  const first = counter();
  expect(first.matches[0].text).toBe("当前值：0");
  const ref = first.matches[0].ref;
  const readCounter = () => mobileuseJson("tree", ref, "--format", "json").body.data;
  const view = readCounter();
  expect(view.snapshotId).not.toBe(first.snapshotId);
  expect(view.tree[0].text).toBe("当前值：0");
  const { bounds } = requireNode(
    flatten(original.tree).find((n) => n.testId === "state-counter-increment"),
    "state/counter increment",
  );
  const x = Math.round(bounds.x + bounds.width / 3);
  const y = Math.round(bounds.y + bounds.height / 2);
  const point = `${x},${y}`;
  const before = downs();
  for (const [code, ...args] of [
    ["INVALID_ARGS", `${original.screen.width},0`],
    ["INVALID_ARGS", `0,${original.screen.height}`],
    ["INVALID_ARGS", point, "--device", "other-device"],
    ["LOCK_REQUIRED", point, "--lock", "expired"],
    ["NOT_FOUND", point, "--app", `${APP_ID}:0`],
    ["TIMEOUT", point, "--timeout", "1ms"],
  ]) {
    const result = mobileuseJson("tap", ...args);
    expect(result.body.error).toMatchObject({ code, data: { delivery: "not_sent" } });
  }
  expect(downs()).toEqual(before);
  expect(counter().matches).toEqual(first.matches);
  for (const [index, args] of [["--app", `${target}:${pid}`], []].entries()) {
    const tap = mobileuseJson("tap", point, ...args);
    expect(tap.body, tap.body.error?.message).toMatchObject({
      ok: true,
      command: "tap",
      data: { deviceId: device, point: { x, y }, via: "adb", delivery: "sent" },
    });
    expect(tap.body.data).not.toHaveProperty("hit");
    before.push(`down ${x}.0,${y}.0`);
    await expect.poll(downs).toEqual(before);
    const text = `当前值：${index + 1}`;
    if (args.length) {
      expect(tap.body.data.ui).toMatchObject({
        kind: "diff",
        baseSnapshotId: original.snapshotId,
        changed: { [ref]: { text } },
      });
    } else {
      expect(tap.body.data).not.toHaveProperty("ui");
    }
    await expect.poll(() => counter().matches[0]).toMatchObject({ ref, text });
    const latest = readCounter();
    expect(latest.snapshotId).not.toBe(view.snapshotId);
    expect(latest.tree[0].text).toBe(text);
    expect(readFileSync(original.snapshotPath, "utf8")).toBe(file);
  }
  const refreshed = fullSnapshot();
  expect(refreshed.snapshotId).not.toBe(original.snapshotId);
  expect(counter().matches[0]).toMatchObject({ ref, text: "当前值：2" });
  expect(readCounter().tree[0].text).toBe("当前值：2");
  const increment = mobileuseJson("find", "--id", "state-counter-increment").body.data.matches[0]
    .ref;
  const twice = mobileuseJson("doubletap", increment).body.data;
  expect(twice).toMatchObject({
    delivery: "sent",
    target: increment,
    ui: {
      kind: "diff",
      baseSnapshotId: refreshed.snapshotId,
      changed: { [ref]: { text: "当前值：4" } },
    },
  });
  expect(twice).not.toHaveProperty("snapshotId");
  expect(counter().matches[0]).toMatchObject({ ref, text: "当前值：4" });
  expect(downs()).toHaveLength(before.length + 2);
  expect(mobileuseJson("key", "HOME").body.data.delivery).toBe("sent");
  await expect.poll(demoApp, { timeout: 10_000 }).toMatchObject({ pid, foreground: false });
  await expect
    .poll(() => adb(device, "shell", "dumpsys", "window").match(/mCurrentFocus=.*/)?.[0])
    .not.toContain(APP_ID);
  expect(mobileuseJson("tap", point, "-a", APP_ID).body.error).toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: { delivery: "not_sent" },
  });
  expect(mobileuseJson("find", "--id", "state-counter-current-value").body).toMatchObject({
    ok: false,
    error: { code: "APP_NOT_FOREGROUND" },
  });
  await launch();
  expect(mobileuseJson("tree", ref).body.error?.code).toBe("STALE_REF");
});

it("compact input diff and JSON share the last observed baseline", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const nodes = flatten(fullSnapshot().tree);
  const increment = requireNode(
    nodes.find((node) => node.testId === "state-counter-increment"),
    "increment",
  );
  const target = `@${increment.id}`;
  const result = mobileuse("tap", target);
  expect(result.code, result.stdout).toBe(0);
  expect(result.stdout).toContain(`tap ${target} sent\n`);
  expect(result.stdout).toMatch(/^diff:$/m);
  expect(result.stdout).toContain("当前值：1");
  const snapshotId = result.stdout.match(/^snapshotId: (.+)$/m)?.[1];
  assert.isDefined(snapshotId);
  const next = mobileuseJson("tap", target, "--format", "json");
  expect(next.body.data.ui).toMatchObject({ kind: "diff", baseSnapshotId: snapshotId });
  assert.isDefined(next.snapshot);
  expect(flatten(next.snapshot.tree).some((node) => node.text === "当前值：2")).toBe(true);
});

it("returns the full UI on the first action after find and a diff on the next action", async () => {
  await launch([], ".debug.ReferenceTapActivity");
  const first = mobileuseJson("find", "First", "--exact").body.data;
  const target = first.matches[0].ref;
  const { body, snapshot } = mobileuseJson("tap", target);
  const initial = body.data;
  expect(initial).toMatchObject({
    delivery: "sent",
    target,
    ui: { kind: "full", text: expect.stringContaining("Calls First") },
  });
  expect(initial.ui.snapshotId).not.toBe(first.snapshotId);
  assert.isDefined(snapshot);
  const log = requireNode(
    flatten(snapshot.tree).find((node) => node.text === "Calls First"),
    "first call",
  );
  const second = mobileuseJson("find", "Second", "--exact").body.data.matches[0].ref;
  const next = mobileuseJson("tap", second);
  expect(next.body.data.ui).toMatchObject({
    kind: "diff",
    baseSnapshotId: initial.ui.snapshotId,
    changed: { [`@${log.id}`]: { text: "Calls First Second" } },
  });
  assert.isDefined(next.snapshot);
  expect(flatten(next.snapshot.tree).find((node) => node.id === log.id)?.text).toBe(
    "Calls First Second",
  );
  expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain("Calls First Second");
});

it("queries targets and captures the UI once each for every successful reference tap", async () => {
  const prop = "debug.mobileuse.perf";
  const previous = adb(device, "shell", "getprop", prop).trim();
  try {
    adb(device, "shell", "setprop", prop, "1");
    await launch([], ".debug.ReferenceTapActivity");
    const pid = adb(device, "shell", "pidof", APP_ID).trim();
    const requests = () =>
      adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "MobileUsePerf:I")
        .split(/\r?\n/)
        .filter((line) => line.startsWith("rpc id="));
    expect(mobileuseJson("tap", "@1").body.error).toMatchObject({
      code: "STALE_REF",
      data: { delivery: "not_sent" },
    });
    const snapshot = mobileuseJson("tree", "--format", "json", "--depth", "1").body.data;
    const file = readFileSync(snapshot.snapshotPath, "utf8");
    const nodes = flatten(JSON.parse(file).tree);
    const first = refByText(nodes, "First");
    const second = refByText(nodes, "Second");
    const view = () => mobileuseJson("tree", first, "--format", "json").body.data;
    const original = view();
    expect(original.snapshotId).not.toBe(snapshot.snapshotId);
    await expect.poll(requests).toHaveLength(2);
    expect(mobileuseJson("tap", refByText(nodes, "Empty")).body.error).toMatchObject({
      code: "UNSUPPORTED",
      data: { delivery: "not_sent" },
    });
    await expect.poll(requests).toHaveLength(3);
    let baseline = snapshot.snapshotId;
    for (const target of [first, second, first]) {
      const before = requests().length;
      const result = mobileuseJson("tap", target);
      expect(result.body, JSON.stringify(result.body.error)).toMatchObject({
        ok: true,
        data: {
          target,
          ui: { kind: "diff", baseSnapshotId: baseline },
          via: "adb",
          delivery: "sent",
        },
      });
      await expect.poll(requests).toHaveLength(before + 2);
      baseline = result.body.data.ui.snapshotId;
      const current = view();
      expect(current.snapshotId).not.toBe(baseline);
      expect(current.tree).toEqual(original.tree);
      await expect.poll(requests).toHaveLength(before + 3);
      expect(readFileSync(snapshot.snapshotPath, "utf8")).toBe(file);
    }
    const twoGroups = "[[[0,0.5,0.5],[80,0.5,0.5]],[[260,0.5,0.5],[340,0.5,0.5]]]";
    const gesture = mobileuseJson("gesture", second, twoGroups);
    expect(gesture.body).toMatchObject({
      ok: true,
      data: {
        target: second,
        action: "gesture",
        release: "confirmed",
        ui: { kind: "diff", baseSnapshotId: baseline },
      },
    });
    await expect.poll(requests).toHaveLength(14);
    expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain(
      "Calls First Second First Second Second",
    );
    await expect.poll(requests).toHaveLength(15);
  } finally {
    adb(device, "shell", "setprop", prop, previous || "''");
  }
});

async function gestureCounter() {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const downs = counterDowns(demoApp().pid);
  const button = requireNode(
    flatten(fullSnapshot().tree).find((n) => n.testId === "state-counter-increment"),
    "increment",
  );
  const { x, y, width, height } = button.bounds;
  const point = [Math.round(x + width / 2), Math.round(y + height / 2)];
  return { button, point, downs, before: downs().length };
}

it("gesture never starts when continue arrives after the original deadline", async () => {
  const { point, downs, before } = await gestureCounter();
  const gate = join(cli.home, "gesture-pause");
  writeFileSync(gate, "continue");
  try {
    const tracks = JSON.stringify([
      [
        [0, ...point],
        [80, ...point],
      ],
    ]);
    const receipt = mobileuseJson("gesture", tracks, "--timeout", "3s").body;
    expect(receipt.error.code).toBe("TIMEOUT");
    await expect.poll(() => readFileSync(gate, "utf8"), { timeout: 3000 }).toBe("expired");
    expect(downs()).toHaveLength(before);
  } finally {
    unlinkSync(gate);
  }
});

it.each(["idle", "sent", "in-flight"])(
  "gesture preserves the right receipt during an adb delay (%s)",
  async (phase) => {
    const { point, downs, before } = await gestureCounter();
    const tracks = [
      [
        [0, ...point],
        [80, ...point],
      ],
    ];
    if (phase === "idle")
      tracks.push([
        [240, ...point],
        [5000, ...point],
      ]);
    const gate = join(cli.home, "gesture-pause");
    writeFileSync(gate, phase);
    try {
      const app = phase === "in-flight" ? ["--app", APP_ID] : [];
      const proc = cli.start("gesture", JSON.stringify(tracks), "--timeout", "10s", ...app);
      const response = text(proc.stdout);
      await expect.poll(() => readFileSync(gate, "utf8"), { timeout: 5000 }).toBe("paused");
      await expect.poll(downs).toHaveLength(before + tracks.length);
      cli("unlock");
      delete cli.env.MOBILEUSE_LOCK;
      cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
      const receipt = JSON.parse(await response);
      if (phase === "idle") {
        expect(receipt.error).toMatchObject({
          code: "LOCK_REQUIRED",
          data: { delivery: "unknown", release: "unknown" },
        });
      } else {
        expect(receipt.data).toMatchObject({
          delivery: "sent",
          release: "confirmed",
          plannedDurationMs: 80,
          actualDurationMs: expect.any(Number),
        });
        if (phase === "in-flight")
          expect(receipt.data.ui).toMatchObject({ kind: "unavailable", code: "LOCK_REQUIRED" });
      }
      if (phase !== "in-flight") {
        expect(
          mobileuseJson("tap", point.join(","), "--timeout", "500ms").body.error,
        ).toMatchObject({
          code: "TIMEOUT",
          data: { delivery: "not_sent" },
        });
      }
      expect(downs()).toHaveLength(before + tracks.length);
    } finally {
      unlinkSync(gate);
    }
    expect(mobileuseJson("tap", point.join(",")).body.data.delivery).toBe("sent");
    await expect.poll(downs).toHaveLength(before + tracks.length + 1);
  },
);

it("gesture does not press the first button when a later track leaves the screen", async () => {
  const { button, downs, before } = await gestureCounter();
  const tracks = "[[[0,0.5,0.5],[80,0.5,0.5]],[[150,0.5,0.5],[200,10000,0.5],[250,0.5,0.5]]]";
  expect(mobileuseJson("gesture", `@${button.id}`, tracks).body.error).toMatchObject({
    code: "INVALID_ARGS",
    data: { delivery: "not_sent" },
  });
  expect(downs()).toHaveLength(before);
});

it("gesture reports expiry before first contact and blocks the next input until cleanup", async () => {
  const { button, point, downs, before } = await gestureCounter();
  const delayed = JSON.stringify([
    [
      [5000, ...point],
      [5200, ...point],
    ],
  ]);
  expect(mobileuseJson("gesture", delayed, "--timeout", "2s").body.error).toMatchObject({
    code: "TIMEOUT",
    data: { delivery: "not_sent" },
  });
  expect(mobileuseJson("tap", `@${button.id}`).body.data.delivery).toBe("sent");
  expect(downs()).toHaveLength(before + 1);
  expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain("当前值：1");
});

it("gesture resolves the moved instance once, allows points outside it and rejects stale targets", async () => {
  await launch([], ".debug.ReferenceTapActivity");
  const original = flatten(fullSnapshot().tree);
  const move = refByText(original, "Move");
  const remove = refByText(original, "Remove");
  expect(mobileuseJson("tap", move).body.data.delivery).toBe("sent");
  const press = (x: number) =>
    JSON.stringify([
      [
        [0, x, 0.5],
        [80, x, 0.5],
      ],
    ]);
  const result = mobileuseJson("gesture", move, press(0.1)).body;
  expect(result).toMatchObject({
    ok: true,
    data: {
      deviceId: device,
      via: "adb",
      target: move,
      delivery: "sent",
      release: "confirmed",
      plannedDurationMs: 80,
    },
  });
  expect(result.data.actualDurationMs).toBeGreaterThanOrEqual(80);
  expect(mobileuseJson("gesture", move, press(-0.35)).body.data.target).toBe(move);
  const invalid = "[[[0,0.1,0.5],[50,0.1,0.5]],[[100,0.1,0.5],[150,1,0.5],[200,0.1,0.5]]]";
  expect(mobileuseJson("gesture", move, invalid).body.error).toMatchObject({
    code: "INVALID_ARGS",
    data: { delivery: "not_sent" },
  });
  expect(mobileuseJson("tap", remove).body.data.delivery).toBe("sent");
  expect(mobileuseJson("gesture", remove, press(0.5)).body.error).toMatchObject({
    code: expect.stringMatching(/^(NOT_HITTABLE|STALE_REF)$/),
    data: { delivery: "not_sent" },
  });
  expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain(
    "Calls move move behind remove",
  );
});

it("follows the moved button and refuses to retarget a same-label replacement", async () => {
  await launch([], ".debug.ReferenceTapActivity");
  const compact = mobileuseJson("tree", "--format", "json", "--depth", "1").body.data;
  const { snapshotId, snapshotPath } = compact;
  const file = readFileSync(snapshotPath, "utf8");
  const find = (text: string) => mobileuseJson("find", text, "--exact").body.data;
  const move = find("Move");
  const remove = find("Remove");
  const a = move.matches[0].ref;
  const b = remove.matches[0].ref;
  expect(flatten(compact.tree).some((node) => node.text === "Move")).toBe(false);
  const subtree = (ref: string) => mobileuseJson("tree", ref, "--format", "json").body.data;
  const original = subtree(a).tree[0];
  let baseline = snapshotId;
  const tap = (target: string, ...args: string[]) => {
    const result = mobileuseJson("tap", target, ...args);
    expect(result.body, JSON.stringify(result.body.error)).toMatchObject({
      ok: true,
      data: {
        via: "adb",
        deviceId: device,
        delivery: "sent",
        target,
        ui: { kind: "diff", baseSnapshotId: baseline },
      },
    });
    baseline = result.body.data.ui.snapshotId;
    return result.body.data;
  };
  const reject = (target: string, code: string) => {
    expect(mobileuseJson("tap", target).body.error).toMatchObject({
      code,
      data: { delivery: "not_sent" },
    });
  };
  reject(`@${JSON.parse(file).pages[0].id}`, "INVALID_ARGS");
  reject("@9007199254740991", "NOT_FOUND");
  const first = tap(a);
  expect(first.ui.changed[a].text).toBe("Moved");
  const moved = subtree(a).tree[0];
  expect(moved.id).toBe(original.id);
  expect(moved.bounds.x).toBeGreaterThan(original.bounds.x);
  expect(find("Move").matches).toEqual([]);
  expect(find("Moved").matches).toMatchObject([{ ref: a }]);
  const removed = tap(b, "--app", APP_ID);
  const next = find("Remove").matches[0].ref;
  expect(next).not.toBe(b);
  expect(removed.ui.removed).toContain(b);
  expect(removed.ui.added[next]).toMatchObject({ text: "Remove" });
  const rejected = mobileuseJson("tap", b);
  expect(rejected.body.error).toMatchObject({
    code: expect.stringMatching(/^(NOT_HITTABLE|STALE_REF)$/),
    data: { delivery: "not_sent" },
  });
  expect(mobileuseJson("tree", b, "--format", "json").body.error?.code).toMatch(
    /^(NOT_HITTABLE|STALE_REF)$/,
  );
  const second = tap(a);
  expect(second.point.x).toBeGreaterThan(first.point.x);
  expect(second.point.x).toBeLessThan(compact.screen.width);
  expect(readFileSync(snapshotPath, "utf8")).toBe(file);
  const latest = fullSnapshot();
  expect(flatten(latest.tree).map((node) => node.text)).toContain("Calls move remove move");
  baseline = latest.snapshotId;
  expect(tap(next).point).toEqual(removed.point);
  expect(flatten(fullSnapshot().tree).map((node) => node.text)).toContain(
    "Calls move remove move replacement",
  );
  await launch([], ".debug.ReferenceTapActivity");
  reject(next, "STALE_REF");
  expect(flatten(fullSnapshot().tree).map((node) => node.text)).toContain("Calls");
});

it("runs a script that deletes one character before submitting the focused field", async () => {
  await launch(["--es", "scene", "keys"], ".debug.TapAreaActivity");
  expect(flatten(fullSnapshot().tree)).toContainEqual(
    expect.objectContaining({ text: "Draft", state: expect.objectContaining({ focused: true }) }),
  );
  expect(mobileuseJson("run", deleteAndSubmit, "--app", APP_ID).body.data).toEqual([
    { key: "DELETE", delivery: "sent", via: "adb", ui: "diff" },
    { key: "ENTER", delivery: "sent", via: "adb", ui: "diff" },
  ]);
  await expect
    .poll(() => flatten(fullSnapshot().tree).map((n) => n.text))
    .toEqual(expect.arrayContaining(["Draf", "Calls submit:Draf"]));
});
