import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { runEnv } from "../shared/run.ts";
import { pair } from "./dual.ts";
import {
  checkedDiff,
  dataFile,
  helperPid,
  type Json,
  node,
  ref,
  type Session,
  session,
} from "./fixture.ts";
import { install, launch, output, device as primaryDevice, sim, waitApp } from "./host.ts";

async function transport(helper: string, device: string, portrait: Json) {
  const child = spawn(helper, [output("xcode-select", "-p"), device]);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function request(line: string) {
    child.stdin.write(`${line}\n`);
    return (await lines.next()).value;
  }
  try {
    const current = await request("screen");
    assert.equal(current, `${portrait.height} ${portrait.width} 90`);
    const stale = `${portrait.width} ${portrait.height} 0`,
      deadline = Date.now() + 10000;
    assert.equal(await request(`press ${stale} 300 570 ${deadline} 50 300 570`), "changed");
    assert.equal(await request(`press ${current} 300 570 0 50 300 570`), "expired");
    assert.equal(await request(`press ${current} 300 570 ${deadline} 50 300 570`), "sent");
  } finally {
    child.stdin.end();
  }
}
function receipt(device: string, x: number, y: number) {
  return { deviceId: device, via: "indigo", delivery: "sent", point: { x, y } };
}
function reject(mobileuse: MobileUse, status: number, code: string, ...args: string[]) {
  const error = mobileuse.error(status, ...args);
  assert.equal(error.code, code);
  assert.equal(error.data.delivery, "not_sent");
}
async function references(
  device: string,
  { bundle, pid, mobileuse, query, target, tree, expand }: Session,
  legacy: boolean,
) {
  const path = dataFile(device, bundle, `keyboard-${pid}`);
  rmSync(path, { force: true });
  async function keyboard(state: string) {
    for (const end = Date.now() + 15000; Date.now() < end; ) {
      if (existsSync(path)) {
        const [actual, top, bottom] = readFileSync(path, "utf8").split(/\s+/);
        if (actual === state) {
          if (state === "shown") assert(Number(top) <= 740 && Number(bottom) >= 790);
          rmSync(path);
          return;
        }
      }
      await sleep(50);
    }
    assert.fail(`Keyboard did not reach ${state}`);
  }
  function snapshot(expected: string[]) {
    const view = tree(),
      window = node(view, "offset");
    assert.deepEqual(window.value?.split(/\s+/).filter(Boolean) ?? [], expected);
    if (!legacy) assert(window.ios.sceneId);
    assert(window.window.touchable);
    assert.deepEqual(view.screen.windowOrigin, { x: 60, y: 240 });
    return view;
  }
  let view = snapshot([]);
  let baseline = view;
  function gesture(...args: string[]) {
    const result = query(...args, "--timeout", "30s");
    baseline = checkedDiff(result, baseline);
    return result;
  }
  const item = (name: string) => node(view, name),
    reference = (name: string) => ref(item(name));
  function click(name: string, x: number, y: number) {
    const target = reference(name);
    const { ui, logs, ...result } = gesture("tap", target);
    assert(logs.cursor);
    assert.deepEqual(result, { ...receipt(device, x * 3, y * 3), target }, name);
    return ui;
  }
  async function editor() {
    click("editor", 250, 125);
    await keyboard("shown");
    reject(mobileuse, 3, "NOT_HITTABLE", "tap", reference("behindKeyboard"), ...target);
    click("dismiss", 35, 285);
    await keyboard("hidden");
    click("behindKeyboard", 100, 765);
  }
  if (legacy) {
    await editor();
    snapshot(["dismiss", "behindKeyboard"]);
    return;
  }
  const original = reference("item-A");
  assert.equal(item("under").visibility.byId, item("transparent").id);
  assert("hitPath" in item("rotated"));
  assert.equal(item("virtual").origin, "a11y");
  reject(mobileuse, 6, "UNSUPPORTED", "tap", reference("missing"), ...target);
  gesture("tap", "570,570");
  click("item-A", 100, 190);
  const helper = helperPid(mobileuse, device);
  process.kill(helper, "SIGSTOP");
  try {
    assert.equal(
      mobileuse.error(7, "tap", original, "--timeout", "300ms", ...target).code,
      "TIMEOUT",
    );
  } finally {
    try {
      process.kill(helper, "SIGCONT");
    } catch (error) {
      assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
    }
  }
  click("item-A", 100, 190);
  click("under", 100, 355);
  click("pass", 250, 355);
  click("virtual", 80, 425);
  click("absolute", 80, 425);
  assert.equal(item("behindDiamond").occlusion.coverage, "path");
  const diamond = gesture("tap", reference("behindDiamond"));
  assert(
    diamond.target === reference("behindDiamond") &&
      diamond.delivery === "sent" &&
      Math.abs(diamond.point.x - 570) > 106,
  );
  for (const [name, x, y, width, cx, cy] of [
    ["behindPartial", 150, 2025, 240, 90, 700],
    ["thin", 915, 1635, 1, 305, 570],
    ["translated", 885, 1200, 1, 295, 425],
  ] as const) {
    assert.deepEqual(item(name).occlusion.remaining, [{ x, y, width, height: 150 }]);
    click(name, cx, cy);
  }
  click("clipped", 70, 495);
  click("rotated", 250, 495);
  const moved = click("move", 100, 125);
  const expanded = expand(view, item("item-A"), original);
  const current = node(expanded, "item-A");
  assert.equal(current.bounds.y - item("item-A").bounds.y, 95 * view.screen.scale);
  assert.deepEqual(moved.changed[original].bounds, current.bounds);
  click("item-A", 190, 285);
  const expected = [
    "cover",
    "item-A",
    "item-A",
    "transparent",
    "pass",
    "host",
    "host",
    "behindDiamond",
    "behindPartial",
    "thin",
    "translated",
    "clipped",
    "rotated",
    "move",
    "item-A",
  ];
  view = snapshot(expected);
  baseline = view;
  assert.equal(reference("item-A"), original);
  click("item-A", 190, 285);
  await editor();
  click("show", 100, 570);
  expected.push("item-A", "dismiss", "behindKeyboard", "show");
  view = snapshot(expected);
  baseline = view;
  assert.equal(item("under").visibility.kind, "blocked");
  click("under", 100, 355);
  expected.push("modal");
  view = snapshot(expected);
  return reference("item-A");
}
async function prepare(mobileuse: MobileUse, device: string, lock: string) {
  for (const host of ["LegacyGeometry", "Geometry"]) {
    const { bundle } = install(device, host);
    const pid = launch(device, bundle, ["-referenceTaps", "YES"]);
    let stale: string | undefined;
    try {
      await waitApp(mobileuse, device, bundle, pid);
      stale = await references(
        device,
        session(mobileuse, pid, bundle, lock),
        host === "LegacyGeometry",
      );
    } finally {
      sim("terminate", device, bundle);
    }
    await waitApp(mobileuse, device, bundle, null);
    if (!stale) continue;
    const start = () =>
      waitApp(mobileuse, device, bundle, launch(device, bundle, ["-recordTaps", "YES"]));
    const entry = await start(),
      target = ["--lock", lock, "--app", bundle];
    assert.equal(mobileuse.error(3, "tap", stale, ...target).code, "STALE_REF");
    function check(rotation: number | null, count: number) {
      const view = mobileuse("tree", "--format", "json", "--full", ...target),
        screen = view.screen;
      assert(screen.scale === 3 && [0, 90].includes(screen.rotation) && screen.windowOrigin.x > 0);
      if (rotation !== null) assert.equal(screen.rotation, rotation);
      assert.deepEqual(
        node(view, "offset").value?.split(/\s+/).filter(Boolean) ?? [],
        Array(count).fill("100,190"),
      );
      return view;
    }
    function tap(...args: string[]) {
      const { ui, logs, ...result } = mobileuse("tap", "300,570", "--timeout", "30s", ...args);
      assert.equal(Boolean(logs?.cursor), args.includes("--app"));
      assert.deepEqual(result, receipt(device, 300, 570));
      if (args.includes("--app")) assert.equal(ui.kind, "diff");
      else assert.equal(ui, undefined);
    }
    return { device, bundle, start, entry, target, check, tap };
  }
  assert.fail("Missing stale reference");
}
type Host = Awaited<ReturnType<typeof prepare>>;
async function rotate(
  mobileuse: MobileUse,
  helperPath: string,
  host: Host,
  other?: Host,
  first = true,
) {
  const { device, entry, target, tap, check, bundle } = host;
  const child = spawn("xcrun", [
    "simctl",
    "spawn",
    device,
    join(dirname(helperPath), "mobileuse-orientation"),
  ]);
  async function orientation(expected: string) {
    child.stdin.write("?");
    const [chunk] = await once(child.stdout, "data");
    assert.equal(chunk.toString(), expected);
  }
  try {
    await orientation("1");
    tap(...target.slice(0, 2));
    const helper = helperPid(mobileuse, device);
    other?.check(first ? 0 : 90, first ? 0 : 6);
    const view = check(0, 1);
    tap(...target);
    const expanded = mobileuse("tree", ref(view.tree[0]), "--format", "json", "--full", ...target);
    assert.notEqual(expanded.snapshotId, view.snapshotId);
    assert.equal(expanded.tree[0].id, view.tree[0].id);
    reject(mobileuse, 2, "INVALID_ARGS", "tap", `${view.screen.width},0`, ...target);
    reject(
      mobileuse,
      3,
      "NOT_FOUND",
      "tap",
      "300,570",
      ...target.slice(0, 2),
      "--app",
      `${bundle}:${entry.pid + 1}`,
    );
    reject(mobileuse, 3, "STALE_REF", "tap", "@1", ...target);
    const portrait = check(0, 2);
    for (let i = 0; i < 2; i++) {
      process.kill(entry.pid, "SIGUSR1");
      await sleep(1000);
    }
    const rotated = mobileuse(
      "tree",
      ref(portrait.tree[0]),
      "--format",
      "json",
      "--full",
      ...target,
    );
    assert.equal(rotated.screen.rotation, 90);
    assert.equal(rotated.tree[0].id, portrait.tree[0].id);
    check(90, 2);
    await orientation("4");
    child.stdin.end();
    assert.equal((await once(child, "close"))[0], 0);
    tap(...target);
    check(90, 3);
    assert.equal(helperPid(mobileuse, device), helper);
    process.kill(helper, "SIGKILL");
    tap(...target);
    assert.notEqual(helperPid(mobileuse, device), helper);
    check(90, 4);
    await transport(helperPath, device, view.screen);
    check(90, 5);
    const diagonal = mobileuse("swipe", "450,420", "300,570", ...target);
    assert.deepEqual(diagonal.point, { x: 450, y: 420 });
    assert.deepEqual(diagonal.end, { x: 300, y: 570 });
    check(90, 6);
    assert.deepEqual(await waitApp(mobileuse, device, bundle, entry.pid), entry);
  } finally {
    child.stdin.end();
  }
}
async function reboot(device: string) {
  for (let attempt = 1; ; attempt++) {
    const booted = spawnSync("xcrun", ["simctl", "bootstatus", device, "-b"], {
      timeout: 90_000,
      encoding: "utf8",
    });
    if (!booted.error && booted.status === 0) return;
    if (attempt >= 3) {
      throw booted.error ?? new Error(`simctl bootstatus failed: ${booted.stderr}`);
    }
    spawnSync("xcrun", ["simctl", "shutdown", device], { encoding: "utf8" });
    await sleep(5000);
  }
}
export async function tap(command: string[], helper: string) {
  const mobileuse = createMobileUse({ command }),
    active = new Map<string, string>();
  try {
    for (const name of ["node", "xcrun"])
      symlinkSync(output("which", name), join(mobileuse.home, name));
    mobileuse.env.PATH = mobileuse.home;
    async function host(device: string) {
      const lock = mobileuse("lock", "-d", device).lockId;
      active.set(device, lock);
      return prepare(mobileuse, device, lock);
    }
    const devices = runEnv.MOBILEUSE_E2E_SECOND_DEVICE ? pair() : [primaryDevice];
    const hosts: Host[] = [];
    for (const id of devices) hosts.push(await host(id));
    const [first, second] = hosts;
    assert(first);
    if (second) {
      await rotate(mobileuse, helper, first, second, true);
      await rotate(mobileuse, helper, second, first, false);
    } else {
      await rotate(mobileuse, helper, first);
    }
    for (const { device, target, start, check, tap } of hosts) {
      sim("shutdown", device);
      try {
        assert(!mobileuse("devices").devices.some((d: Json) => d.id === device));
        reject(mobileuse, 8, "DISCONNECTED", "tap", "300,570", ...target.slice(0, 2));
      } finally {
        await reboot(device);
      }
      await start();
      const rotation = check(null, 0).screen.rotation;
      tap(...target);
      check(rotation, 1);
      const before = performance.now();
      const { ui, logs, ...result } = mobileuse(
        "longpress",
        "300,570",
        "--duration",
        "800",
        ...target,
      );
      assert(logs.cursor);
      assert.deepEqual(result, receipt(device, 300, 570));
      assert.equal(ui.kind, "diff");
      assert(performance.now() - before >= 800);
      check(rotation, 2);
    }
  } finally {
    try {
      for (const [device, lock] of active) {
        spawnSync("xcrun", [
          "simctl",
          "terminate",
          device,
          "io.github.mimichunterz.mobileuse.geometry",
        ]);
        mobileuse("unlock", "--lock", lock);
      }
    } finally {
      mobileuse.close();
    }
  }
}
