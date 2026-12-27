import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { NodeState } from "@mimichunterz/mobileuse-protocol";
import { parse } from "yaml";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { runDirectory } from "../shared/run.ts";
import { measure } from "../shared/timing.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";
export type Json = ReturnType<typeof JSON.parse>;
export type Rect = { x: number; y: number; width: number; height: number };
export interface Item {
  id: number;
  rootId: number;
  simpleName: string;
  testId: string;
  text: string;
  label: string;
  value: string;
  hint: string;
  actions: string[];
  state: NodeState;
  bounds: Rect;
  origin: string;
  source: string;
  role: string;
  ios: Json;
  touch: Json;
  window: Json;
  occlusion: Json;
  hitPath: Json;
  gesture: Json;
  actionParams: Json;
  visibility: Json;
  children?: Item[];
  isContainer?: boolean;
  isPresented?: boolean;
}
export function walk(items: Item[]): Item[] {
  return items.flatMap((node) => [node, ...walk(node.children ?? [])]);
}
export function one<T>(items: T[]): T {
  assert.equal(items.length, 1, JSON.stringify(items));
  return items[0] as T;
}
export function tagged(nodes: Item[]) {
  return (name: string) => one(nodes.filter((n) => n.testId === name));
}
export function node(view: Json, name: string) {
  return tagged(walk(view.tree))(name);
}
export function ref(n: Item) {
  return `@${n.id}`;
}
export function saved(view: Json) {
  const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
  assert.equal(view.snapshotId, full.snapshotId);
  assert(!("truncated" in full));
  return full;
}
export function refreshed(view: Json, result: Json) {
  assert.notEqual(result.snapshotId, view.snapshotId);
  assert.notEqual(result.snapshotPath, view.snapshotPath);
}
export function checkedDiff(receipt: Json, previous: Json) {
  assert(!("snapshotId" in receipt));
  const { ui } = receipt;
  assert.equal(ui.kind, "diff", JSON.stringify(ui));
  assert.equal(ui.baseSnapshotId, previous.snapshotId);
  refreshed(previous, ui);
  return ui;
}
export function helperPid(mobileuse: MobileUse, device: string) {
  return Number(
    one(
      output(
        "pgrep",
        "-P",
        String(mobileuse("daemon", "status").pid),
        "-f",
        `mobileuse-indigo .*${device}$`,
      ).split(/\s+/),
    ),
  );
}
export function dataFile(device: string, bundle: string, name: string) {
  return join(sim("get_app_container", device, bundle, "data"), "tmp", name);
}
export function session(mobileuse: MobileUse, pid: number, bundle: string, lock: string) {
  function query(...args: string[]) {
    return mobileuse(...args, ...active.target);
  }
  function tree(...args: string[]) {
    return query("tree", ...args, "--full", "--format", "json");
  }
  function expand(view: Json, item: Item, reference = ref(item)) {
    const result = tree(reference);
    refreshed(view, result);
    const current = one(walk(saved(result).tree).filter((n) => n.id === item.id));
    assert.deepEqual(result.tree, [current]);
    assert(!("pages" in result));
    return result;
  }
  function capture(yamlFormat: boolean, folder?: string, step?: string) {
    const yaml: string = yamlFormat ? query("tree", "--format", "yaml") : "";
    const view = yaml ? parse(yaml) : query("tree", "--format", "json");
    const full = saved(view);
    if (!yaml) assert.deepEqual(full.screen, view.screen);
    const nodes = walk(full.tree),
      pages = walk(full.pages);
    assert.equal(new Set([...nodes, ...pages].map((n) => n.id)).size, nodes.length + pages.length);
    const scale: number = full.screen.scale;
    assert(full.screen.unit === "px" && scale > 1);
    const directory = join(runDirectory(), folder ?? "");
    if (folder) {
      mkdirSync(directory, { recursive: true });
      copyFileSync(view.snapshotPath, join(directory, `${step}.json`));
    }
    return {
      yaml,
      view,
      full,
      nodes,
      pages,
      tag: tagged(nodes),
      scale,
      image: join(directory, `${step}.png`),
    };
  }
  async function advance(ms: number) {
    process.kill(pid, "SIGUSR1");
    await sleep(ms);
  }
  const active = {
    mobileuse,
    pid,
    bundle,
    lock,
    get target() {
      return ["--app", bundle, "--lock", this.lock];
    },
    query,
    tree,
    expand,
    capture,
    advance,
  };
  return active;
}
export type Session = ReturnType<typeof session>;
export async function run(
  host: string,
  args: string[],
  verify: (s: Session) => Promise<void> | void,
  mask?: number,
) {
  const { bundle } = install(device, host);
  const mobileuse = createMobileUse();
  let launched = false;
  try {
    // Resolve the device and start the daemon before competing with a cold
    // simulator launch. Do not repeat either operation on timeout.
    const lock = measure(
      runDirectory(),
      "acquire device",
      () => mobileuse("lock", "-d", device).lockId,
    );
    let active: Session | undefined;
    try {
      const pid = launch(device, bundle, args, mask);
      launched = true;
      await waitApp(mobileuse, device, bundle, pid);
      active = session(mobileuse, pid, bundle, lock);
      await verify(active);
    } finally {
      const lockId = active?.lock ?? lock;
      const result = mobileuse("unlock", "--lock", lockId);
      assert(result.released && result.lockId === lockId && result.deviceId === device);
    }
  } finally {
    try {
      if (launched) sim("terminate", device, bundle);
    } finally {
      mobileuse.close();
    }
  }
}
