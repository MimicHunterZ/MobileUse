import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  APP_ID,
  adb,
  device,
  flatten,
  fullSnapshot,
  launch,
  museJson,
  requireNode,
  setupDemo,
} from "./demo.ts";

setupDemo();

it("deletes once at the cursor and submits the focused field without replacing its snapshot", async () => {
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
    expect(museJson("key", "DELETE", ...args).body.error).toMatchObject({
      code,
      data: { delivery: "not_sent" },
    });
  }
  for (const [key, ...args] of [["DELETE"], ["ENTER", "--app", APP_ID]] as const) {
    expect(museJson("key", key, ...args).body.data).toEqual({
      deviceId: device,
      key,
      via: "adb",
      delivery: "sent",
    });
  }
  const frozen = museJson("tree", `@${field.id}`, "--full", "--format", "json").body.data;
  expect(frozen.snapshotId).toBe(original.snapshotId);
  expect(frozen.tree).toEqual([field]);
  const nodes = flatten(fullSnapshot().tree);
  expect(nodes.map((n) => n.text)).toEqual(expect.arrayContaining(["Draf", "Calls submit:Draf"]));
});

it("dismisses the foreground dialog with BACK", async () => {
  await launch(["--ez", "show_dialog", "true"]);
  const texts = () => flatten(fullSnapshot().tree).map((n) => n.text);
  await expect.poll(texts).toContain("确认操作");
  expect(museJson("key", "BACK", "--app", APP_ID).body.data).toEqual({
    deviceId: device,
    key: "BACK",
    via: "adb",
    delivery: "sent",
  });
  await expect.poll(texts).not.toContain("确认操作");
  expect(texts()).toContain("alice");
});

it("delivers tap and doubletap while retaining the frozen counter until refresh", async () => {
  await launch(["--es", "scene", "state/counter"], ".debug.CaseScenarioActivity");
  const { pid, target } = museJson("apps", "-d", device).body.data.apps.find(
    (a: { appId: string }) => a.appId === APP_ID,
  );
  const downs = () =>
    adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("down "));
  const original = fullSnapshot();
  const file = readFileSync(original.snapshotPath, "utf8");
  const counter = () => museJson("find", "--id", "state-counter-current-value").body.data;
  const first = counter();
  expect(first.matches[0].text).toBe("当前值：0");
  const ref = first.matches[0].ref;
  const frozen = () => museJson("tree", ref, "--format", "json").body.data;
  const view = frozen();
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
    const result = museJson("tap", ...args);
    expect(result.body.error).toMatchObject({ code, data: { delivery: "not_sent" } });
  }
  expect(downs()).toEqual(before);
  expect(counter()).toEqual(first);
  for (const args of [["--app", `${target}:${pid}`], []]) {
    const tap = museJson("tap", point, ...args);
    expect(tap.body, tap.body.error?.message).toMatchObject({
      ok: true,
      command: "tap",
      data: { deviceId: device, point: { x, y }, via: "adb", delivery: "sent" },
    });
    expect(tap.body.data).not.toHaveProperty("hit");
    before.push(`down ${x}.0,${y}.0`);
    await expect.poll(downs).toEqual(before);
    expect(counter()).toEqual(first);
    expect(frozen()).toEqual(view);
    expect(readFileSync(original.snapshotPath, "utf8")).toBe(file);
  }
  const refreshed = fullSnapshot();
  expect(refreshed.snapshotId).not.toBe(original.snapshotId);
  expect(counter().matches[0].text).toBe("当前值：2");
  expect(museJson("tree", ref).body.error.code).toBe("STALE_REF");
  const increment = museJson("find", "--id", "state-counter-increment").body.data.matches[0].ref;
  expect(museJson("doubletap", increment).body.data).toMatchObject({
    delivery: "sent",
    target: increment,
    snapshotId: refreshed.snapshotId,
  });
  expect(counter().matches[0].text).toBe("当前值：2");
  fullSnapshot();
  expect(counter().matches[0].text).toBe("当前值：4");
  const current = counter();
  expect(museJson("key", "HOME").body.data.delivery).toBe("sent");
  await expect
    .poll(() => adb(device, "shell", "dumpsys", "window").match(/mCurrentFocus=.*/)?.[0])
    .not.toContain(APP_ID);
  expect(museJson("tap", point, "-a", APP_ID).body.error).toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: { delivery: "not_sent" },
  });
  expect(counter()).toEqual(current);
  await launch();
  expect(museJson("tree", current.matches[0].ref).body.error.code).toBe("STALE_REF");
});

it("reuses stable refs without an SDK request, recapture or snapshot mutation", async () => {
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
    expect(museJson("tap", "@1").body.error).toMatchObject({
      code: "STALE_REF",
      data: { delivery: "not_sent" },
    });
    const snapshot = museJson("tree", "--format", "json", "--depth", "1").body.data;
    const file = readFileSync(snapshot.snapshotPath, "utf8");
    const nodes = flatten(JSON.parse(file).tree);
    const ref = (name: string) =>
      `@${
        requireNode(
          nodes.find((n) => n.text === name),
          name,
        ).id
      }`;
    const first = ref("First");
    const second = ref("Second");
    const view = () => museJson("tree", first, "--format", "json").body.data;
    const original = view();
    const before = requests();
    expect(before).toHaveLength(1);
    expect(museJson("tap", ref("Empty")).body.error).toMatchObject({
      code: "UNSUPPORTED",
      data: { delivery: "not_sent" },
    });
    for (const target of [first, second, first]) {
      const result = museJson("tap", target);
      expect(result.body, JSON.stringify(result.body.error)).toMatchObject({
        ok: true,
        data: { target, snapshotId: snapshot.snapshotId, via: "adb", delivery: "sent" },
      });
      expect(view()).toEqual(original);
      expect(readFileSync(snapshot.snapshotPath, "utf8")).toBe(file);
    }
    expect(requests()).toEqual(before);
    expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain("Calls First Second First");
    expect(requests()).toHaveLength(2);
  } finally {
    adb(device, "shell", "setprop", prop, previous || "''");
  }
});

it("keeps frozen positions after movement and replacement until a full capture", async () => {
  await launch([], ".debug.ReferenceTapActivity");
  const compact = museJson("tree", "--format", "json", "--depth", "1").body.data;
  const { snapshotId, snapshotPath } = compact;
  const file = readFileSync(snapshotPath, "utf8");
  const find = (text: string) => museJson("find", text, "--exact").body.data;
  const move = find("Move");
  const remove = find("Remove");
  const a = move.matches[0].ref;
  const b = remove.matches[0].ref;
  expect(flatten(compact.tree).some((node) => node.text === "Move")).toBe(false);
  const frozen = (ref: string) => museJson("tree", ref, "--format", "json").body.data;
  const original = frozen(b);
  const tap = (target: string, ...args: string[]) => {
    const result = museJson("tap", target, ...args);
    expect(result.body, JSON.stringify(result.body.error)).toMatchObject({
      ok: true,
      data: { via: "adb", deviceId: device, delivery: "sent", target, snapshotId },
    });
    return result.body.data.point;
  };
  const reject = (target: string, code: string) => {
    expect(museJson("tap", target).body.error).toMatchObject({
      code,
      data: { delivery: "not_sent" },
    });
  };
  reject(`@${JSON.parse(file).pages[0].id}`, "INVALID_ARGS");
  reject("@9007199254740991", "NOT_FOUND");
  const first = tap(a);
  const removed = tap(b, "--app", APP_ID);
  expect(tap(b)).toEqual(removed);
  expect(tap(a)).toEqual(first);
  expect(frozen(b)).toEqual(original);
  expect(find("Move")).toEqual(move);
  expect(find("Remove")).toEqual(remove);
  expect(readFileSync(snapshotPath, "utf8")).toBe(file);
  const latest = fullSnapshot();
  expect(flatten(latest.tree).map((node) => node.text)).toContain(
    "Calls move remove replacement behind",
  );
  expect(latest.snapshotId).not.toBe(snapshotId);
  reject(a, "STALE_REF");
  reject(b, "STALE_REF");
  const moved = find("Moved").matches[0].ref;
  const result = museJson("tap", moved).body;
  expect(result.data).toMatchObject({
    snapshotId: latest.snapshotId,
    target: moved,
    delivery: "sent",
  });
  expect(result.data.point.x).toBeGreaterThan(first.x);
  expect(result.data.point.x).toBeLessThan(compact.screen.width);
  expect(flatten(fullSnapshot().tree).map((n) => n.text)).toContain(
    "Calls move remove replacement behind move",
  );
  const next = find("Remove").matches[0].ref;
  await launch([], ".debug.ReferenceTapActivity");
  reject(next, "STALE_REF");
  expect(flatten(fullSnapshot().tree).map((node) => node.text)).toContain("Calls");
});
