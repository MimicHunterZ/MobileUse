import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { RawNode } from "../protocol/schema/ui.ts";

/**
 * Structural e2e against the demo App on a real device or emulator.
 * Picks `MUSE_E2E_DEVICE`, or the only online device. Assertions check structure and field
 * separation, never exact ref numbers beyond what the numbering rules guarantee.
 */

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "packages/cli/dist/bin.mjs");
const APK = join(ROOT, "sdk/android/demo-app/build/outputs/apk/debug/demo-app-debug.apk");
const APP_ID = "io.github.mimichunterz.mobileuse.demo";

function adb(device: string, ...args: string[]): string {
  return execFileSync("adb", ["-s", device, ...args], { encoding: "utf8" });
}

function pickDevice(): string {
  const fromEnv = process.env.MUSE_E2E_DEVICE;
  if (fromEnv) return fromEnv;
  const online = execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === "device")
    .map((parts) => parts[0] as string);
  if (online.length !== 1) {
    throw new Error(
      `Need exactly one online device or MUSE_E2E_DEVICE; found: ${online.join(", ")}`,
    );
  }
  return online[0] as string;
}

function flatten(roots: RawNode[]): RawNode[] {
  return roots.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

interface CliResult {
  code: number;
  stdout: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Android demo App end-to-end", () => {
  const device = pickDevice();
  const home = mkdtempSync(join(tmpdir(), "muse-e2e-android-"));
  let lockId = "";

  const muse = (...args: string[]): CliResult => {
    const res = spawnSync("node", [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, MUSE_HOME: home, MUSE_LOCK: lockId || undefined },
    });
    return { code: res.status ?? -1, stdout: res.stdout };
  };
  const museJson = (...args: string[]) => {
    const res = muse(...args);
    return { code: res.code, body: JSON.parse(res.stdout) };
  };
  const tree = (...args: string[]) => {
    const res = muse("tree", ...args);
    expect(res.code, res.stdout).toBe(0);
    return res.stdout;
  };

  const launch = async (extraArgs: string[] = []) => {
    adb(device, "shell", "am", "force-stop", APP_ID);
    adb(device, "shell", "am", "start", "-W", "-n", `${APP_ID}/.MainActivity`, ...extraArgs);
    for (let i = 0; i < 30; i++) {
      const apps = museJson("apps", "-d", device).body;
      if (apps.ok && apps.data.apps.some((a: { appId: string }) => a.appId === APP_ID)) return;
      await sleep(500);
    }
    throw new Error("demo App did not connect");
  };

  /** Smallest and largest @ref in a YAML tree. */
  const refRange = (yaml: string) => {
    const refs = [...yaml.matchAll(/ @(\d+)\b/g)].map((m) => Number(m[1]));
    return { min: Math.min(...refs), max: Math.max(...refs) };
  };

  beforeAll(async () => {
    adb(device, "install", "-r", APK);
    await launch();
    const lock = museJson("lock", "-d", device, "--note", "e2e");
    expect(lock.code, JSON.stringify(lock.body)).toBe(0);
    lockId = lock.body.data.lockId;
  });

  afterAll(() => {
    if (lockId) muse("unlock");
    muse("daemon", "stop");
    rmSync(home, { recursive: true, force: true });
  });

  it("tree: valid YAML, separated text fields, label omitted when equal to text", () => {
    const yaml = tree();
    const parsed = parseYaml(yaml) as { snapshotId: string; tree: unknown[] };
    expect(parsed.tree.length).toBeGreaterThan(0);
    expect(yaml).not.toContain("bounds");
    expect(yaml).toMatch(/ImageButton @\d+ \[id="back_btn", label="返回", click\]/);
    expect(yaml).toMatch(
      /EditText @\d+ \[id="input_user", hint="用户名", [^\]]*setText\]: "alice"/,
    );
    expect(yaml).toMatch(/TextView @\d+: "帮助"/);
    expect(yaml).not.toContain('label="帮助"');
    expect(yaml).toMatch(/\+\d+ folded/);
    expect(yaml).toMatch(/\+\d+ below/);
  });

  it("keeps one complete file across depth, page and search views", () => {
    const view = parseYaml(tree("--depth", "1"));
    const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
    expect(full.snapshotId).toBe(view.snapshotId);
    expect(full.tree[0].children.length).toBeGreaterThan(0);
    const page = full.pages[0];
    const sub = museJson("tree", `@${page.id}`, "--format", "json").body.data;
    expect(sub.tree[0].id).toBe(page.rootId);
    const found = museJson("find", "--id", "input_user").body.data;
    for (const data of [sub, found]) {
      expect(data.snapshotPath).toBe(view.snapshotPath);
      expect(data.snapshotId).toBe(view.snapshotId);
    }
    expect(parseYaml(tree()).snapshotPath).not.toBe(view.snapshotPath);
    expect(JSON.parse(readFileSync(view.snapshotPath, "utf8"))).toEqual(full);
  });

  it("routes adapter, provider and accessibility nodes into the same snapshot", () => {
    const data = museJson("tree", "--full", "--format", "json").body.data;
    const nodes = flatten(data.tree);
    expect(nodes.find((n) => n.text === "会员专属")).toMatchObject({
      origin: "view",
      source: "adapter:CustomBadgeViewAdapter",
    });
    expect(nodes.find((n) => n.testId === "tag_vip")).toMatchObject({
      origin: "view",
      source: "adapter:BadgeTagAdapter",
    });
    expect(nodes.find((n) => n.testId === "canvas_cta")).toMatchObject({
      origin: "mock-canvas",
      actions: ["click"],
    });
    const bar = nodes.find((n) => n.text === "Q1营收");
    expect(bar).toMatchObject({ origin: "a11y", actions: ["click"] });
    expect(tree(`@${bar?.id}`, "--full")).toContain("Q1营收");
    expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
  });

  it("numbering: global across snapshots, old refs are STALE_REF, subtree keeps refs", () => {
    const first = tree();
    const firstRange = refRange(first);
    const second = tree();
    const secondRange = refRange(second);
    expect(secondRange.min).toBeGreaterThan(firstRange.max);

    const stale = museJson("tree", `@${firstRange.min}`);
    expect(stale.code).toBe(3);
    expect(stale.body.error.code).toBe("STALE_REF");

    const editRef = /EditText @(\d+)/.exec(second)?.[1];
    expect(editRef).toBeDefined();
    const sub = tree(`@${editRef}`, "--full");
    expect(sub).toContain(`EditText @${editRef}`);

    const beyond = museJson("tree", `@${secondRange.max + 10_000}`);
    expect(beyond.code).toBe(3);
    expect(beyond.body.error.code).toBe("NOT_FOUND");
  });

  it("find: text / --id / --class, compressed and offscreen nodes included", () => {
    const yaml = tree();
    const backRef = /ImageButton @(\d+)/.exec(yaml)?.[1];

    const byText = museJson("find", "返回").body;
    expect(byText.ok).toBe(true);
    expect(byText.data.matches).toContainEqual(
      expect.objectContaining({
        ref: `@${backRef}`,
        className: "ImageButton",
        label: "返回",
        testId: "back_btn",
      }),
    );

    const byId = museJson("find", "--id", "input_user").body.data.matches;
    expect(byId).toHaveLength(1);
    expect(byId[0]).toMatchObject({ className: "EditText", text: "alice", hint: "用户名" });

    const offscreen = museJson("find", "列表项 #20", "--exact").body.data.matches;
    expect(offscreen).toHaveLength(1);
    expect(offscreen[0].visibility).toMatch(/^offscreen/);

    const frames = museJson("find", "--class", "FrameLayout").body.data.matches;
    expect(frames.length).toBeGreaterThanOrEqual(6);

    expect(museJson("find").code).toBe(2);
  });

  it("App restart: old refs are STALE_REF and numbering keeps increasing", async () => {
    const before = refRange(tree());
    await launch();
    const stale = museJson("tree", `@${before.min}`);
    expect(stale.code).toBe(3);
    expect(stale.body.error.code).toBe("STALE_REF");
    const after = refRange(tree());
    expect(after.min).toBeGreaterThan(before.max);
  });

  it("applies ancestor transforms, ignores focus-only overlays and scopes virtual IDs", async () => {
    await launch(["--ez", "geometry", "true"]);
    const nodes = flatten(museJson("tree", "--full", "--format", "json").body.data.tree);
    const target = nodes.find((n) => n.text === "覆盖目标");
    expect(target?.bounds).toMatchObject({ width: 120, height: 90 });
    const blocker = target?.visibility;
    if (blocker?.kind !== "blocked") throw new Error("expected transparent overlay");
    expect(nodes.find((n) => n.id === blocker.byId)?.visibility?.kind).toBe("hidden");
    const bars = nodes.filter((n) => n.origin === "a11y");
    expect(bars.map((n) => n.text)).toEqual(["图表甲", "图表乙"]);
    expect(new Set(bars.map((n) => n.id)).size).toBe(2);
  });

  it("dialog: lower window collapses as blocked", async () => {
    await launch(["--ez", "show_dialog", "true"]);
    await sleep(800);
    const yaml = tree();
    expect(yaml).toMatch(/DecorView @\d+ \[blocked\?? by @\d+, \+\d+ nodes\]/);
    expect(yaml).toContain("确认操作");
  });
});
