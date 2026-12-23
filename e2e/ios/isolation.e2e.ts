import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { createMuse } from "../shared/cli.ts";
import { runEnv } from "../shared/run.ts";
import { closeApps, concurrent, pair } from "./dual.ts";
import { type Item, type Json, one, ref, refreshed, saved, walk } from "./fixture.ts";
import { build, launch, output, sim, waitApp } from "./host.ts";

function product(host: string) {
  const { MUSE_IOS_APPS: folder } = process.env;
  if (!folder) return build(host);
  const app = join(folder, `${host}.app`);
  return {
    app,
    bundle: output("plutil", "-extract", "CFBundleIdentifier", "raw", join(app, "Info.plist")),
  };
}
async function withoutAdb(device: string, bundle: string, pid: number) {
  const muse = createMuse();
  try {
    symlinkSync(process.execPath, join(muse.home, "node"));
    muse.env.PATH = `${muse.home}:/usr/bin:/bin:/usr/sbin:/sbin`;
    assert.notEqual(spawnSync("which", ["adb"], { env: muse.env }).status, 0);
    assert(muse("devices").devices.every((d: Json) => d.platform === "ios"));
    await waitApp(muse, device, bundle, pid);
    const key = muse("lock", "-d", device).lockId;
    try {
      assert.equal(
        one<Json>(muse("find", "--id", "save", "--lock", key, "-a", bundle).matches).text,
        "Save",
      );
    } finally {
      assert(muse("unlock", "--lock", key).released);
    }
  } finally {
    muse.close();
  }
}
function connection(pid: number) {
  return one(
    output("lsof", "-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:ESTABLISHED", "-Fn")
      .split("\n")
      .filter((l) => l.startsWith("n127.0.0.1:")),
  );
}
test("device discovery, queue and snapshot isolation across iOS and Android", async () => {
  const [first, second] = pair(),
    android = runEnv.MUSE_E2E_ANDROID_DEVICE;
  assert(android);
  const { app, bundle } = product("UIKit"),
    replacement = product("SwiftUI");
  const demo = "io.github.mimichunterz.mobileuse.demo";
  const active: string[] = [];
  const muse = createMuse({ android: { device: android, app: demo } });
  const locks = new Map<string, string>();
  function start(device: string) {
    sim("install", device, app);
    const pid = launch(device, bundle, []);
    active.push(device);
    return pid;
  }
  function reject(status: number, code: string, ...args: string[]) {
    assert.equal(muse.error(status, ...args).code, code);
  }
  function check(target: string[], found: Json) {
    const match = one<Json>(found.matches),
      view = muse("tree", match.ref, "--full", "--format", "json", ...target);
    refreshed(found, view);
    const item = one(walk(saved(found).tree).filter((n) => ref(n) === match.ref));
    assert.deepEqual(view.tree, [item]);
    assert.equal(item.testId, match.testId);
    return match.ref;
  }
  function refresh(target: string[], previous: Json) {
    const view = muse("tree", "--format", "json", ...target);
    assert(view.snapshotPath !== previous.snapshotPath && view.snapshotId !== previous.snapshotId);
    const match = one<Json>(previous.matches);
    const subtree = muse("tree", match.ref, "--format", "json", "--full", ...target);
    refreshed(view, subtree);
    assert.equal(ref(one<Item>(subtree.tree)), match.ref);
    const found = muse("find", "--id", match.testId, ...target);
    refreshed(subtree, found);
    assert.equal(check(target, found), match.ref);
    return found;
  }
  try {
    const pid = start(first),
      otherPid = start(second);
    await withoutAdb(first, bundle, pid);
    const adb = (...args: string[]) => output("adb", "-s", android, "shell", ...args);
    adb("am", "start", "-W", "--activity-clear-task", "-n", `${demo}/.MainActivity`);
    const demoPid = Number(adb("pidof", demo));
    const expected = [
      { device: first, id: bundle, pid, platform: "ios" },
      { device: second, id: bundle, pid: otherPid, platform: "ios" },
      { device: android, id: demo, pid: demoPid, platform: "android" },
    ];
    const devices = expected.map((e) => e.device);
    const listed = muse("devices").devices;
    for (const { device, platform } of expected) {
      const entry = one<Json>(listed.filter((d: Json) => d.id === device));
      assert(entry.platform === platform && entry.state === "online");
    }
    await waitApp(muse, first, bundle, pid);
    await waitApp(muse, second, bundle, otherPid);
    const connections = () => [connection(pid), connection(otherPid)];
    const before = connections();
    await Promise.all(
      [devices, [first], [second]].map(async (selected) => {
        const { apps } = await concurrent(
          muse,
          "apps",
          ...(selected.length === 1 ? ["-d", String(selected[0])] : []),
        );
        for (const app of apps)
          if (devices.includes(app.deviceId)) assert(selected.includes(app.deviceId));
        for (const e of expected.filter((e) => selected.includes(e.device))) {
          const app = one<Json>(
            apps.filter((a: Json) => a.deviceId === e.device && a.appId === e.id),
          );
          assert(
            app.target === `${e.device}/${e.id}` &&
              app.pid === e.pid &&
              app.platform === e.platform,
          );
        }
      }),
    );
    assert.deepEqual(connections(), before);
    reject(2, "AMBIGUOUS", "lock");
    const targets = expected.map(({ device, id, pid }) => {
      const lock = muse("lock", "-d", device);
      assert.equal(lock.deviceId, device);
      locks.set(device, lock.lockId);
      return ["--lock", lock.lockId, "-a", `${id}:${pid}`] as string[];
    });
    const [a, b, c] = targets as [string[], string[], string[]],
      key = String(locks.get(first));
    reject(4, "DEVICE_BUSY", "lock", "-d", first);
    reject(2, "INVALID_ARGS", "tree", "-d", second, ...a);
    reject(3, "NOT_FOUND", "tree", "--lock", key, "-a", `${bundle}:${otherPid}`);
    reject(3, "NOT_FOUND", "tree", "--lock", key, "-a", `${second}/${bundle}`);
    process.kill(pid, "SIGSTOP");
    let completed = 0;
    const pending = [a, a].map((t) =>
      concurrent(muse, "find", "--id", "save", ...t).finally(() => {
        completed++;
      }),
    );
    let other: Json, third: Json;
    try {
      other = await concurrent(muse, "find", "--id", "save", ...b);
      third = await concurrent(muse, "find", "--id", "input_user", ...c);
      assert.equal(completed, 0);
    } finally {
      process.kill(pid, "SIGCONT");
    }
    const [initial, queued] = await Promise.all(pending);
    refreshed(initial, queued);
    assert.deepEqual(initial.matches, queued.matches);
    assert.equal(new Set([initial, other, third].map((r) => r.snapshotPath)).size, 3);
    check(a, initial);
    const updated = refresh(a, initial);
    check(b, other);
    check(c, third);
    sim("install", first, replacement.app);
    const foreground = launch(first, replacement.bundle, []);
    try {
      await waitApp(muse, first, replacement.bundle, foreground);
      await waitApp(muse, first, bundle, pid, false);
      assert.deepEqual(connections(), before);
      reject(2, "AMBIGUOUS", "tree", "--lock", key);
      reject(8, "APP_NOT_FOREGROUND", "key", "HOME", ...a);
      const original = one<Json>(updated.matches).ref;
      reject(8, "APP_NOT_FOREGROUND", "find", "--id", "save", ...a);
      reject(8, "APP_NOT_FOREGROUND", "tree", original, ...a);
      reject(8, "APP_NOT_FOREGROUND", "tree", ...a);
      reject(3, "STALE_REF", "tree", original, "--lock", key, "-a", replacement.bundle);
    } finally {
      sim("terminate", first, replacement.bundle);
    }
    await waitApp(muse, first, replacement.bundle, null);
    check(b, other);
    check(c, third);
    refresh(b, other);
    refresh(c, third);
  } finally {
    try {
      for (const [device, key] of locks) {
        const result = muse("unlock", "--lock", key);
        assert(result.released && result.deviceId === device);
      }
    } finally {
      closeApps(
        muse,
        active.map((device) => [device, bundle] as [string, string]),
      );
    }
  }
}, 600000);
