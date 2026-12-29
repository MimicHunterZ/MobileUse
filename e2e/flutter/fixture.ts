import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { InputResult, RawNode } from "@mimichunterz/mobileuse-protocol";
import { checkJson, checkSnapshotView, type JsonView } from "@mimichunterz/mobileuse-snapshot-test";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { createMobileUse } from "../shared/cli.ts";
import { flatten, requireNode } from "../shared/nodes.ts";
import { runDirectory, runEnv, selectedDevice } from "../shared/run.ts";
import { loadScenarios } from "../shared/scenarios.ts";
import { measure } from "../shared/timing.ts";
import { app, build, install, ios, shell, simctl, via } from "./build.ts";
import { captureFlutterTree } from "./wait.ts";

export { api, app, ios, linkage, output, pm, via } from "./build.ts";
export const device = selectedDevice();
export let mobileuse: ReturnType<typeof createMobileUse>;
export const target = ["--app", app];
let pid: number;
let file: string;
let tempDirectory: string;

beforeAll(() => {
  build();
  mobileuse = createMobileUse(ios ? {} : { android: { device, app } });
  mobileuse.env.MOBILEUSE_LOCK = measure(
    runDirectory(),
    "acquire device",
    () => mobileuse("lock", "-d", device).lockId,
  );
  install();
  tempDirectory = ios
    ? measure(runDirectory(), "Flutter data", () =>
        join(simctl("get_app_container", device, app, "data"), "tmp"),
      )
    : "code_cache";
}, 600000);
afterEach(async () => {
  if (!pid) return;
  if (ios) {
    const path = appTempFile(`ci138-${pid}`);
    const { CI138_TRACE: trace } = process.env;
    if (trace && existsSync(path)) {
      const events = readFileSync(path, "utf8")
        .trimEnd()
        .split("\n")
        .map((s) => JSON.parse(s));
      appendFileSync(
        trace,
        `${JSON.stringify({ source: "flutter", pid, events, received: read() })}\n`,
      );
    }
    simctl("terminate", device, app);
    await expect
      .poll(() => mobileuse("apps", "-d", device).apps, { timeout: 30000, interval: 200 })
      .not.toContainEqual(expect.objectContaining({ appId: app, pid }));
  } else shell("am", "force-stop", app);
  pid = 0;
});

export const catalog = loadScenarios("flutter", ios ? "ios" : "android");
export type Scenario = (typeof catalog)[number];
const checks = new Map<string, (scene: Scenario) => Promise<void>>();
export function testScene(id: string, check: (scene: Scenario) => Promise<void>) {
  if (checks.has(id)) throw new Error(`Duplicate Flutter check: ${id}`);
  checks.set(id, check);
}

export function runScenes(suite: "catalog" | "input") {
  const requested = runEnv.MOBILEUSE_E2E_CASE;
  const selected = catalog.filter((scene) => {
    if (suite === "input") return !scene.report || checks.has(scene.id);
    return scene.report && (!requested || requested === scene.id);
  });
  if (!selected.length) throw new Error(`Unknown Flutter scene: ${requested}`);
  const result = { selected, passed: 0 };
  for (const scene of selected) {
    const check = checks.get(scene.id);
    if (!check) throw new Error(`No Flutter ${suite} check for ${scene.id}`);
    it(`${scene.id} ${scene.title}`, async () => {
      await check(scene);
      result.passed++;
    });
  }
  return result;
}

export function appTempFile(name: string) {
  return join(tempDirectory, name);
}

export async function launch(entry: Scenario) {
  const scene = entry.page ?? entry.id;
  if (ios) {
    const response = execFileSync(
      "xcrun",
      ["simctl", "launch", "--terminate-running-process", device, app],
      { encoding: "utf8", env: { ...process.env, SIMCTL_CHILD_MOBILEUSE_SCENE: scene } },
    );
    expect(response.startsWith(`${app}: `)).toBe(true);
    pid = Number(response.split(": ")[1]);
  } else {
    shell("am", "start", "-S", "-W", "--es", "scene", scene, "-n", `${app}/.MainActivity`);
    // API 24 can return from am start -W before pidof sees the new process.
    pid = Number(await vi.waitFor(() => shell("pidof", app), { timeout: 3000 }));
  }
  // PIDs can be reused across launches. Only this process's callbacks count.
  file = appTempFile(`taps-${pid}`);
  if (ios && scene === "swipe") writeFileSync(appTempFile(`ci138-${pid}`), "");
  if (ios) writeFileSync(file, "");
  else shell("run-as", app, "truncate", "-s", "0", file);
  await expect
    .poll(() => mobileuse("apps", "-d", device).apps, { timeout: 30000, interval: 200 })
    .toContainEqual(expect.objectContaining({ appId: app, pid }));
  return pid;
}
export function read() {
  const data = ios ? readFileSync(file, "utf8").trim() : shell("run-as", app, "cat", file);
  return data ? data.split("\n") : [];
}
export { flatten, requireNode };
export function oneNode(nodes: RawNode[], name: string) {
  expect(nodes, name).toHaveLength(1);
  return requireNode(nodes[0], name);
}
export function checkDiff({ ui, ...receipt }: InputResult) {
  expect(receipt).not.toHaveProperty("snapshotId");
  if (ui?.kind !== "diff") throw new Error(`Expected a post-input diff, got ${JSON.stringify(ui)}`);
  expect(ui.snapshotId).not.toBe(ui.baseSnapshotId);
  return receipt;
}

export async function refresh(mounts = 0) {
  const deadline = performance.now() + 25000;
  for (;;) {
    const yaml = await captureFlutterTree((timeout) =>
      mobileuse.raw("tree", "--format", "yaml", ...target, "--timeout", `${timeout}ms`),
    );
    const view = parse(yaml);
    const { snapshotId, snapshotPath } = view;
    const full: JsonView = JSON.parse(readFileSync(snapshotPath, "utf8"));
    checkSnapshotView(view, target, full);
    const nodes = flatten(full.tree);
    if (nodes.filter((n) => n.flutter?.platformViewId === 0).length < mounts) {
      if (performance.now() > deadline) throw new Error("Missing platform views");
      await sleep(100);
      continue;
    }
    const byClass = (name: string) => nodes.filter((n) => n.simpleName === name);
    const tagged = (key: string) =>
      oneNode(
        nodes.filter((n) => n.testId === key),
        key,
      );
    const text = (key: string) =>
      oneNode(
        nodes.filter((n) => n.text === key),
        key,
      );
    const expand = (id: number) => {
      const data = mobileuse("tree", `@${id}`, "--full", "--format", "json", ...target);
      expect(data.snapshotId).not.toBe(snapshotId);
      expect(data.snapshotPath).not.toBe(snapshotPath);
      expect(data.tree[0].id).toBe(id);
      return data.tree[0];
    };
    function current(node: RawNode) {
      const live = expand(node.id);
      expect(live).toMatchObject({ id: node.id, className: node.className, origin: node.origin });
      checkJson(JSON.parse(readFileSync(snapshotPath, "utf8")), full);
      return live;
    }
    function tap(node: RawNode) {
      const ref = `@${node.id}`;
      const result = mobileuse("tap", ref, ...target);
      expect(checkDiff(result)).toMatchObject({ target: ref, via, delivery: "sent" });
      return result.point;
    }
    return {
      yaml,
      full,
      snapshotId,
      snapshotPath,
      nodes,
      byClass,
      tagged,
      text,
      expand,
      current,
      tap,
      pid,
    };
  }
}
export async function open(entry: Scenario) {
  await launch(entry);
  const scene = entry.page ?? entry.id;
  return refresh(
    scene === "dual"
      ? 2
      : (scene.startsWith("mixed-") && scene !== "mixed-reverse") || scene === "hybrid"
        ? 1
        : 0,
  );
}
