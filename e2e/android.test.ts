import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stringifyJson } from "@mimichunterz/mobileuse-protocol";
import { checkJson } from "@mimichunterz/mobileuse-snapshot-test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { RawNode } from "../protocol/schema/ui.ts";
import { verifyPixels } from "./flutter/pixels.mjs";
import { captureFlutterTree } from "./flutter/wait.ts";
import { checkSnapshot } from "./snapshot.ts";

/**
 * Structural e2e against the demo App on a real device or emulator.
 * Picks `MUSE_E2E_DEVICE`, or the only online device. Assertions check structure and field
 * separation, never exact ref numbers beyond what the numbering rules guarantee.
 */

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "packages/cli/dist/bin.mjs");
const APK =
  process.env.MUSE_E2E_APK ??
  join(ROOT, "sdk/android/demo-app/build/outputs/apk/debug/demo-app-debug.apk");
const APP_ID = "io.github.mimichunterz.mobileuse.demo";
const CASE_IDS = [
  ...Array.from({ length: 34 }, (_, index) => `A${String(index + 1).padStart(2, "0")}`),
  ...Array.from({ length: 12 }, (_, index) => `B${String(index + 1).padStart(2, "0")}`),
];
const NATIVE_CASE_IDS = new Set([
  "A01",
  "A17",
  "A20",
  "A22",
  "A27",
  "A30",
  "B01",
  "B02",
  "B03",
  "B04",
  "B05",
  "B06",
  "B07",
  "B08",
  "B09",
  "B10",
  "B11",
  "B12",
]);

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

function tapNode(device: string, node: RawNode): void {
  const x = Math.round(node.bounds.x + node.bounds.width / 2);
  const y = Math.round(node.bounds.y + node.bounds.height / 2);
  adb(device, "shell", "input", "tap", String(x), String(y));
}

function requireNode(node: RawNode | undefined, description: string): RawNode {
  if (!node) throw new Error(`Missing node: ${description}`);
  return node;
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
    const body = JSON.parse(res.stdout);
    if (body.ok && (args[0] === "tree" || args[0] === "find")) checkSnapshot(body.data, args);
    return { code: res.code, body };
  };
  const tree = (...args: string[]) => {
    const res = muse("tree", "--format", "yaml", ...args);
    expect(res.code, res.stdout).toBe(0);
    checkSnapshot(parseYaml(res.stdout), args);
    return res.stdout;
  };
  const fullSnapshot = () => {
    const response = museJson("tree", "--full", "--format", "json");
    expect(response.code, response.code ? stringifyJson(response.body, false) : "").toBe(0);
    return response.body.data;
  };

  const launch = async (extraArgs: string[] = [], activity = ".MainActivity") => {
    adb(device, "shell", "am", "force-stop", APP_ID);
    adb(
      device,
      "shell",
      "am",
      "start",
      "-W",
      "--activity-clear-task",
      "-n",
      `${APP_ID}/${activity}`,
      ...extraArgs,
    );
    for (let i = 0; i < 30; i++) {
      const apps = museJson("apps", "-d", device).body;
      if (
        apps.ok &&
        apps.data.apps.some(
          (a: { appId: string; foreground: boolean }) => a.appId === APP_ID && a.foreground,
        )
      )
        return;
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
    adb(device, "shell", "am", "force-stop", APP_ID);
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

  it("keeps the first find snapshot when a background refresh is rejected before dispatch", async () => {
    const first = museJson("find", "--id", "input_user").body.data;
    const ref = first.matches[0].ref;
    expect(parseYaml(tree(ref)).snapshotPath).toBe(first.snapshotPath);
    expect(museJson("key", "HOME", "--app", APP_ID).body.data).toEqual({
      deviceId: device,
      via: "adb",
      delivery: "sent",
      key: "HOME",
    });
    try {
      const app = () =>
        museJson("apps", "-d", device).body.data.apps.find(
          (a: { appId: string }) => a.appId === APP_ID,
        );
      await expect.poll(() => app()?.foreground, { timeout: 10_000 }).toBe(false);
      await expect
        .poll(() => adb(device, "shell", "dumpsys", "window").match(/mCurrentFocus=.*/)?.[0])
        .not.toContain(APP_ID);
      expect(museJson("find", "--id", "input_user").body.data).toEqual(first);
      expect(museJson("tap", ref).body.error).toMatchObject({
        code: "APP_NOT_FOREGROUND",
        data: { delivery: "not_sent" },
      });
      expect(museJson("key", "ENTER", "--app", APP_ID).body.error).toMatchObject({
        code: "APP_NOT_FOREGROUND",
        data: { delivery: "not_sent" },
      });
      expect(parseYaml(tree(ref)).snapshotPath).toBe(first.snapshotPath);
      const file = readFileSync(first.snapshotPath, "utf8");
      expect(museJson("tree", "--format", "json").body.error.code).toBe("APP_NOT_FOREGROUND");
      expect(parseYaml(tree(ref)).snapshotPath).toBe(first.snapshotPath);
      expect(museJson("find", "--id", "input_user").body.data).toEqual(first);
      expect(readFileSync(first.snapshotPath, "utf8")).toBe(file);
      const pid = app().pid;
      adb(
        device,
        "shell",
        "am",
        "start",
        "-W",
        "--activity-single-top",
        "-n",
        `${APP_ID}/.MainActivity`,
      );
      await expect.poll(app, { timeout: 10_000 }).toMatchObject({ pid, foreground: true });
      expect(museJson("find", "--id", "input_user").body.data).toEqual(first);
      expect(fullSnapshot().snapshotId).not.toBe(first.snapshotId);
      expect(museJson("tree", ref).body.error.code).toBe("STALE_REF");
    } finally {
      await launch();
    }
  });

  it("defaults to compact text and resolves the same page as text, YAML and JSON", () => {
    const current = muse("tree");
    expect(current.code, current.stdout).toBe(0);
    expect(current.stdout).toMatch(/\ntree:\nDecorView @\d+/);
    expect(current.stdout).not.toContain(" folded");
    const page = current.stdout.match(/MainActivity (@\d+) root=@\d+/)?.[1];
    if (!page) throw new Error(current.stdout);
    const yaml = parseYaml(tree(page));
    const text = muse("tree", page);
    expect(text.code, text.stdout).toBe(0);
    expect(text).toEqual(muse("tree", page, "--format", "text"));
    expect(text.stdout).toContain(`snapshotId: ${yaml.snapshotId}\n`);
    expect(text.stdout).toContain(`snapshotPath: ${yaml.snapshotPath}\n`);
    const json = museJson("tree", page, "--format", "json");
    expect(json.body.data.snapshotId).toBe(yaml.snapshotId);
    expect(current.stdout).toContain(`snapshotId: ${yaml.snapshotId}\n`);
  });

  it("tree: valid YAML, separated text fields, label omitted when equal to text", () => {
    const yaml = tree();
    const parsed = parseYaml(yaml) as { snapshotId: string; tree: unknown[] };
    expect(parsed.tree.length).toBeGreaterThan(0);
    expect(yaml).not.toContain("bounds");
    expect(yaml).toMatch(/ImageButton @\d+ \[id="back_btn", label="返回", (?:focused, )?click\]/);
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
    checkJson(JSON.parse(readFileSync(view.snapshotPath, "utf8")), full);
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

  it("reports loss of window focus without hiding the application tree", async () => {
    await launch(["--ez", "unfocused", "true"]);
    const yaml = parseYaml(tree());
    const full = JSON.parse(readFileSync(yaml.snapshotPath, "utf8"));
    expect(yaml.hasWindowFocus).toBe(false);
    expect(full.screen.hasWindowFocus).toBe(false);
    expect(full.tree.length).toBeGreaterThan(0);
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

  it.each([false, true])(
    "captures mixed Compose and AndroidView nodes with transform=%s",
    async (transform) => {
      await launch(["--ez", "transform", String(transform)], ".debug.ComposeActivity");
      const yaml = tree();
      const { snapshotPath, snapshotId } = parseYaml(yaml);
      const nodes = flatten(JSON.parse(readFileSync(snapshotPath, "utf8")).tree);
      const byTag = (tag: string) => nodes.find((n) => n.testId === tag);
      expect(requireNode(byTag("search-hint"), "search-hint").visibility).toBeUndefined();
      expect(byTag("under-title")?.visibility).toMatchObject({
        kind: "blocked",
        byId: requireNode(byTag("overlay-target"), "overlay-target").id,
      });
      const button = byTag("submit");
      expect(button).toMatchObject({
        simpleName: "Compose.Button",
        origin: "compose",
        actions: ["click"],
        visibility: { kind: "blocked", inferred: true },
      });
      expect(button?.text).toBeUndefined();
      expect(button?.children?.[0]?.text).toBe("提交");
      expect(byTag("input")?.actions).toContain("setText");
      expect(byTag("input")?.text).toBe("alice");
      expect(byTag("enabled")?.state.checked).toBe(true);
      expect(byTag("list")?.state.scrollable).toBe(true);
      expect(byTag("clipped")?.visibility).toMatchObject({ kind: "offscreen", direction: "below" });
      for (const [tag, text] of [
        ["interop", "内嵌原生文本"],
        ["partial", "部分裁剪"],
      ] as const) {
        const mount = byTag(tag);
        const native = mount?.children?.[0];
        expect(native).toMatchObject({ text, origin: "view" });
        expect(native?.bounds).toEqual(mount?.bounds);
        expect(native?.visibility).toBeUndefined();
      }
      const mount = requireNode(byTag("interop")?.children?.[0], "embedded View");
      const embedded = museJson("tap", `@${mount.id}`);
      expect(embedded.body, JSON.stringify(embedded.body.error)).toMatchObject({
        ok: true,
        data: {
          snapshotId,
          target: `@${mount.id}`,
          delivery: "sent",
        },
      });
      const { x, y, width, height } = mount.bounds;
      const point = embedded.body.data.point;
      if (transform) {
        expect(mount.ext?.hitPath).toBeDefined();
        expect(point.x).toBeGreaterThanOrEqual(Math.max(0, x));
        expect(point.x).toBeLessThan(x + width);
        expect(point.y).toBeGreaterThanOrEqual(y);
        expect(point.y).toBeLessThan(y + height);
      } else {
        expect(point).toEqual({ x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) });
      }
      for (const index of [1, 2]) {
        const text = `重叠原生${index}`;
        expect(nodes.filter((n) => n.text === text)).toHaveLength(1);
        expect(byTag(`overlap${index}`)?.children?.[0]).toMatchObject({ origin: "view", text });
      }
      const find = museJson("find", "--id", "submit").body.data;
      expect(find.snapshotId).toBe(snapshotId);
      expect(find.matches[0].ref).toBe(`@${button?.id}`);
      const sub = tree(find.matches[0].ref, "--full");
      expect(parseYaml(sub).snapshotPath).toBe(snapshotPath);
      expect(sub).toContain("提交");
    },
  );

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

  it("taps once at the requested px and retains the frozen counter until refresh", async () => {
    await launch(["--es", "case_id", "A15"], ".debug.CaseScenarioActivity");
    const { pid, target } = museJson("apps", "-d", device).body.data.apps.find(
      (a: { appId: string }) => a.appId === APP_ID,
    );
    const downs = () =>
      adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "DemoTap:I")
        .split(/\r?\n/)
        .filter((line) => line.startsWith("down "));
    const original = fullSnapshot();
    const file = readFileSync(original.snapshotPath, "utf8");
    const counter = () => museJson("find", "--id", "a15-current-value").body.data;
    const first = counter();
    expect(first.matches[0].text).toBe("当前值：0");
    const ref = first.matches[0].ref;
    const frozen = () => museJson("tree", ref, "--format", "json").body.data;
    const view = frozen();
    const { bounds } = requireNode(
      flatten(original.tree).find((n) => n.testId === "a15-increment"),
      "A15 increment",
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
    const current = counter();
    adb(device, "shell", "input", "keyevent", "KEYCODE_HOME");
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

  describe("Android tap regions", () => {
    const open = async (scene: string, compose: boolean) => {
      await launch(
        ["--es", "scene", scene],
        compose ? ".debug.ComposeTapActivity" : ".debug.TapAreaActivity",
      );
      const pid = adb(device, "shell", "pidof", APP_ID).trim();
      const events = () =>
        adb(
          device,
          "logcat",
          "-d",
          "-v",
          "raw",
          `--pid=${pid}`,
          "-s",
          compose ? "ComposeTap:I" : "TapCase:I",
        )
          .split(/\r?\n/)
          .filter((line) => line && !line.startsWith("---------"));
      const calls = () =>
        events()
          .filter((line) => line.startsWith("call "))
          .map((line) => line.slice(5));
      let snapshot = fullSnapshot();
      const view = (name: string) =>
        requireNode(
          flatten(snapshot.tree).find(
            (n) => n.text === name || n.label === name || n.testId === name,
          ),
          name,
        );
      const ref = (name: string) => `@${view(name).id}`;
      const tap = (name: string) => {
        const target = name.includes(",") ? name : ref(name);
        const result = museJson("tap", target);
        expect(result.code, JSON.stringify(result.body)).toBe(0);
        if (name.includes(",")) {
          const [x, y] = name.split(",").map(Number);
          expect(result.body.data.point).toEqual({ x, y });
        } else {
          expect(result.body.data).toMatchObject({ target, snapshotId: snapshot.snapshotId });
        }
        return result.body.data.point;
      };
      const reject = (name: string, code: string) => {
        const target = ref(name);
        const before = events();
        const result = museJson("tap", target);
        expect(result.body.error, JSON.stringify(result.body)).toMatchObject({
          code,
          data: { delivery: "not_sent" },
        });
        expect(result.code).toBe(code === "UNSUPPORTED" ? 6 : 3);
        const frozen = museJson("tree", target, "--format", "json").body.data;
        expect(frozen.snapshotId).toBe(snapshot.snapshotId);
        expect(frozen.snapshotPath).toBe(snapshot.snapshotPath);
        expect(events()).toEqual(before);
        return result.body.error.message;
      };
      return {
        events,
        calls,
        view,
        nodes: () => flatten(snapshot.tree),
        screen: snapshot.screen,
        ref,
        tap,
        reject,
        refresh: () => {
          snapshot = fullSnapshot();
        },
      };
    };

    it("clips touch to the parent even when View drawing allows overflow", async () => {
      const { tap, calls, view, reject } = await open("overflow", false);
      expect(tap("partial")).toEqual({ x: 200, y: 375 });
      expect(view("outside").visibility?.kind).not.toBe("offscreen");
      reject("outside", "OFFSCREEN");
      reject("bar", "OFFSCREEN");
      tap("200,400");
      await expect.poll(calls).toEqual(["partial", "under"]);
    });

    it("Compose tap respects padding order and offsets inside clickable", async () => {
      const { tap, calls } = await open("padding", true);
      expect(tap("base")).toEqual({ x: 610, y: 500 });
      tap("lower");
      expect(tap("bottom")).toEqual({ x: 610, y: 1500 });
      await expect.poll(calls).toEqual(["base", "lower", "bottom"]);
    });

    it("Compose tap reuses refs across recomposition and lets the transparent sibling receive Home", async () => {
      const prop = "debug.mobileuse.perf";
      const previous = adb(device, "shell", "getprop", prop).trim();
      try {
        adb(device, "shell", "setprop", prop, "1");
        const { tap, calls, events, view, ref, refresh } = await open("controls", true);
        const pid = adb(device, "shell", "pidof", APP_ID).trim();
        const rpcCount = () =>
          adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "MobileUsePerf:I")
            .split(/\r?\n/)
            .filter((line) => line.startsWith("rpc id=")).length;
        const original = museJson("find", "Press 0", "--exact").body.data;
        expect(original.matches[0].ref).toBe(ref("Press 0"));
        expect(view("button").actions).toContain("click");
        expect(view("Press 0").actions).not.toContain("click");
        expect(view("Gesture").actions).not.toContain("click");
        expect(view("Home").visibility?.kind).toBe("blocked");
        expect(rpcCount()).toBe(1);
        tap("button");
        tap("custom");
        tap("Press 0");
        tap("Gesture");
        expect(tap("card").x).toBe(750);
        tap("Favorite");
        tap("Home");
        await expect
          .poll(calls)
          .toEqual(["button", "custom", "button", "gesture", "card", "favorite", "nav"]);
        expect(events().filter((line) => line.startsWith("down "))).toHaveLength(7);
        expect(museJson("find", "Press 0", "--exact").body.data).toEqual(original);
        expect(rpcCount()).toBe(1);
        refresh();
        expect(view("Press 2").text).toBe("Press 2");
        expect(rpcCount()).toBe(2);
      } finally {
        adb(device, "shell", "setprop", prop, previous || "''");
      }
    });

    it("Compose tap resolves pointer-only blockers, both AndroidView overlap directions and transforms", async () => {
      const { tap, calls, view, nodes } = await open("controls", true);
      const back = view("back");
      const cover = back.visibility;
      if (cover?.kind !== "blocked") throw new Error("Missing pointerInput blocker");
      expect(nodes().find((n) => n.id === cover.byId)).toMatchObject({
        origin: "compose",
        actions: [],
      });
      expect(back.ext?.touch?.blockerIds).toContain(cover.byId);
      tap("433,942");
      expect(tap("back")).toEqual({ x: 735, y: 942 });
      expect(nodes().filter((n) => n.text === "nestedNative")).toHaveLength(1);
      expect(tap("nestedNative")).toEqual({ x: 680, y: 430 });
      expect(view("mount-nativeBack").children?.[0]?.id).toBe(view("nativeBack").id);
      tap("450,1125");
      expect(tap("nativeBack")).toEqual({ x: 740, y: 1125 });
      expect(view("composeBack").ext?.touch?.blockerIds).toContain(view("nativeFront").id);
      tap("450,1305");
      expect(tap("composeBack")).toEqual({ x: 730, y: 1305 });
      expect(view("Rotated").ext?.hitPath).toBeDefined();
      tap("Rotated");
      expect(view("mount-movedNative").ext?.hitPath).toBeDefined();
      expect(view("movedNative").bounds).toEqual(view("mount-movedNative").bounds);
      expect(tap("movedNative")).toEqual({ x: 820, y: 1540 });
      await expect
        .poll(calls)
        .toEqual([
          "front",
          "back",
          "nestedNative",
          "composeFront",
          "nativeBack",
          "nativeFront",
          "composeBack",
          "rotated",
          "movedNative",
        ]);
    });

    it("Compose tap keeps clipped bounds frozen after scrolling until refresh", async () => {
      const { tap, ref, calls, view, refresh, reject, nodes } = await open("scroll", true);
      expect(nodes().some((n) => n.text === "Unplaced")).toBe(false);
      expect(view("Item1").bounds).toMatchObject({ y: 700, height: 300 });
      expect(view("Item1").ext?.touch?.clip).toEqual({ x: 0, y: 700, width: 800, height: 50 });
      const old = ref("Item1");
      reject("Item2", "OFFSCREEN");
      const first = tap("Item1");
      expect(first).toEqual({ x: 400, y: 725 });
      tap("Scroll");
      await expect.poll(calls).toEqual(["item1", "scroll"]);
      expect(tap("Item1")).toEqual(first);
      await expect.poll(calls).toEqual(["item1", "scroll", "item2"]);
      reject("Item2", "OFFSCREEN");
      refresh();
      expect(museJson("tap", old).body.error).toMatchObject({
        code: "STALE_REF",
        data: { delivery: "not_sent" },
      });
      expect(tap("Item1")).toEqual({ x: 400, y: 550 });
      await expect.poll(calls).toEqual(["item1", "scroll", "item2", "item1"]);
    });

    it("swipes up from the screen center without an app selector", async () => {
      const { events, screen } = await open("swipe", false);
      const x = Math.floor(screen.width / 2);
      const y = Math.floor(screen.height / 2);
      const result = museJson("swipe", "up", "--distance", "120");
      expect(result.body, JSON.stringify(result.body)).toMatchObject({
        ok: true,
        data: { deviceId: device, point: { x, y }, end: { x, y: y - 120 }, delivery: "sent" },
      });
      expect(events().filter((line) => line.startsWith("down "))).toEqual([`down ${x}.0 ${y}.0`]);
    });

    it.each([
      ["View", "swipe", false],
      ["Compose", "swipe", true],
      ["AndroidView", "interop", true],
    ] as const)(
      "%s swipe cancels the child and scrolls while refs stay frozen",
      async (_, scene, compose) => {
        const { calls, events, tap, ref, view, refresh } = await open(scene, compose);
        const old = ref("Row1");
        expect(view("Row1").bounds.y).toBe(700);
        const target = ref("SwipeList");
        const result = museJson("swipe", target, "up");
        expect(result.code, JSON.stringify(result.body)).toBe(0);
        const { point, end, snapshotId } = result.body.data;
        expect(end).toEqual({ x: point.x, y: point.y - 450 });
        await expect.poll(calls).toEqual([`cancel${Math.floor((point.y - 400) / 300)}`]);
        expect(events().filter((line) => line.startsWith("down "))).toHaveLength(1);
        expect(museJson("tree", old, "--format", "json").body.data.snapshotId).toBe(snapshotId);
        expect(tap("Row1")).toEqual({ x: 500, y: 850 });
        await expect.poll(() => calls().at(-1)).toBe("tap2");
        refresh();
        expect(view("Row1").bounds.y).toBe(400);
        expect(museJson("swipe", old, "up").body.error.code).toBe("STALE_REF");
        expect(tap("Row1")).toEqual({ x: 500, y: 550 });
        await expect.poll(() => calls().at(-1)).toBe("tap1");
      },
    );

    it("Compose distinguishes tap, longpress and horizontal swipe at the same point", async () => {
      const { calls, tap, refresh, view } = await open("swipe", true);
      const start = "500,850";
      tap(start);
      await expect.poll(calls).toEqual(["tap1"]);
      expect(museJson("longpress", start).code).toBe(0);
      await expect.poll(calls).toEqual(["tap1", "long1"]);
      expect(museJson("swipe", start, "800,850").code).toBe(0);
      await expect.poll(calls).toEqual(["tap1", "long1", "cancel1", "drag1"]);
      refresh();
      expect(view("Row1").bounds.y).toBe(700);
    });

    it("keeps holes, separated strips, independent children and a one-pixel edge", async () => {
      const { calls, events, tap, reject, refresh, view } = await open("areas", false);
      const statusBar = adb(device, "shell", "dumpsys", "input").match(
        /StatusBar.*?touchableRegion=\[0,0\]\[\d+,(\d+)\]/,
      )?.[1];
      if (Number(statusBar) === 128) {
        tap("450,75");
        expect(events()).toEqual([]);
      }
      tap("450,139");
      const under = tap("under");
      expect(under.x).toBe(765);
      if (Number(statusBar) === 128) expect(under.y).toBe(139);
      tap("split");
      tap("hole");
      expect(tap("onePixel").x).toBe(899);
      expect(tap("union")).toEqual({ x: 450, y: 665 });
      tap("listener");
      tap("pass");
      tap("card");
      tap("favorite");
      expect(tap("uncertain")).toEqual({ x: 450, y: 1145 });
      tap("disabled");
      await expect.poll(events).toContain("down 600.0 1530.0");
      reject("rotated", "OFFSCREEN");
      tap("scroll");
      reject("rotated", "OFFSCREEN");
      refresh();
      expect(view("rotated").ext?.hitPath).toBeDefined();
      const rotated = tap("rotated");
      expect(rotated.x).toBeGreaterThanOrEqual(610);
      expect(rotated.y).toBeGreaterThan(1340);
      await expect
        .poll(calls)
        .toEqual([
          "cover",
          "under",
          "split",
          "hole",
          "onePixel",
          "cover",
          "listener",
          "pass",
          "card",
          "favorite",
          "loading",
          "scroll",
          "rotated",
        ]);
    });

    it("dispatches through a transparent navigation layer without changing the requested ref", async () => {
      const { tap, events, calls, view } = await open("navigation", false);
      const original = museJson("find", "首页", "--exact").body.data;
      expect(original.matches[0].ref).toBe(`@${view("首页").id}`);
      expect(tap("首页")).toEqual({ x: 160, y: 420 });
      expect(tap("homeIcon")).toEqual({ x: 160, y: 340 });
      expect(tap("消息")).toEqual({ x: 500, y: 420 });
      const bar = Number(
        adb(device, "shell", "dumpsys", "input").match(
          /StatusBar.*?touchableRegion=\[0,0\]\[\d+,(\d+)\]/,
        )?.[1],
      );
      expect(tap("clipped")).toEqual({ x: 450, y: Math.floor((bar + 150) / 2) });
      await expect.poll(calls).toEqual(["home", "home", "parent", "cover"]);
      expect(events().filter((line) => line.startsWith("down "))).toHaveLength(4);
      expect(museJson("find", "首页", "--exact").body.data).toEqual(original);
    });

    it("sends one tap without matching other app windows and lets the top window receive it", async () => {
      const { tap, events, calls, refresh, view } = await open("windows", false);
      const downs = () => events().filter((line) => line.startsWith("down "));
      const center = { x: 500, y: 630 };
      tap("openDialog");
      await sleep(500);
      expect(tap("base")).toEqual(center);
      await sleep(500);
      expect(downs()).toHaveLength(1);
      tap("openDialog");
      await sleep(500);
      refresh();
      expect(view("base").visibility?.kind).toBe("blocked");
      expect(tap("base")).toEqual(center);
      await sleep(500);
      expect(downs()).toHaveLength(2);
      tap("openDialog");
      await sleep(500);
      refresh();
      const dialog = tap("dialog");
      await sleep(500);
      tap("openPopup");
      await sleep(500);
      const popup = tap("base");
      expect(popup).toEqual(center);
      for (const [name, point] of [
        ["dialog", dialog],
        ["popup", popup],
      ] as const) {
        const recorded = events()
          .filter((line) => line.startsWith(name))
          .map((line) => line.split(" ").slice(1).map(Number));
        expect(recorded.map((row) => row[0])).toEqual([0, 1]);
        for (const [, x, y, rawX, rawY] of recorded) {
          expect([rawX, rawY]).toEqual([point.x, point.y]);
          expect(x).toBe(name === "dialog" ? 250 : 500);
          expect(y).toBeGreaterThan(0);
          expect(y).toBeLessThan(260);
          expect(rawY).toBeGreaterThan(Number(y));
        }
      }
      await expect
        .poll(calls)
        .toEqual(["openDialog", "openDialog", "openDialog", "dialog", "openPopup", "popup"]);
      expect(downs()).toHaveLength(4);
    });

    it("keeps coordinate controls for drawer and search overlap", async () => {
      const { tap, calls, view } = await open("controls", false);
      tap("727,263");
      tap("menu");
      const { y, height } = view("title").bounds;
      tap(`303,${y + height / 2}`);
      tap("title");
      await expect.poll(calls).toEqual(["drawer", "menu", "search", "title"]);
    });

    it.each(["View tap", "Compose tap"])(
      "%s uses the five exposed px above the IME and rejects the fully covered control",
      async (kind) => {
        const compose = kind === "Compose tap";
        const setting = "show_ime_with_hard_keyboard";
        const previous = adb(device, "shell", "settings", "get", "secure", setting).trim();
        try {
          if (previous !== "1") adb(device, "shell", "settings", "put", "secure", setting, "1");
          const { tap, reject, calls, refresh, view } = await open("keyboard", compose);
          tap(compose ? "editor" : "openIme");
          const top = () =>
            Number(
              adb(device, "shell", "dumpsys", "input").match(
                /InputMethod.*?touchableRegion=\[0,(\d+)\]/,
              )?.[1],
            );
          await expect.poll(top, { timeout: 10000 }).toBeGreaterThan(0);
          await sleep(500);
          const edge = top();
          adb(device, "shell", "input", "text", String(edge));
          refresh();
          if (compose) expect(view("row115").bounds).toMatchObject({ y: edge - 5, height: 131 });
          reject(compose ? "row116" : "lower", "NOT_HITTABLE");
          const point = tap(compose ? "row115" : "strip");
          expect(point.y).toBe(edge - 3);
          await expect.poll(calls).toEqual(compose ? ["row115"] : ["openIme", "strip"]);
        } finally {
          if (previous === "null") adb(device, "shell", "settings", "delete", "secure", setting);
          else if (previous !== "1")
            adb(device, "shell", "settings", "put", "secure", setting, previous);
        }
      },
    );
  });

  it("opens every dedicated Android case and captures its page tree", async () => {
    for (const caseId of CASE_IDS) {
      await launch(["--es", "case_id", caseId], ".debug.CaseScenarioActivity");
      const response = museJson("tree", "--full", "--format", "json");
      expect(response.code, `${caseId}: ${JSON.stringify(response.body)}`).toBe(0);
      expect(response.body.data.pages[0].simpleName, caseId).toBe("CaseScenarioActivity");
      const nodes = flatten(response.body.data.tree);
      expect(
        nodes.some((node) => node.text?.includes(caseId)),
        caseId,
      ).toBe(true);
      if (!NATIVE_CASE_IDS.has(caseId)) {
        expect(
          nodes.some((node) => node.origin === "compose"),
          caseId,
        ).toBe(true);
      }
    }
  }, 600_000);

  it("dialog: lower window collapses as blocked", async () => {
    await launch(["--ez", "show_dialog", "true"]);
    await sleep(800);
    const yaml = tree();
    expect(yaml).toMatch(/DecorView @\d+ \[blocked\?? by @\d+, \+\d+ nodes\]/);
    expect(yaml).toContain("确认操作");
  });

  it("ScrollView omits offscreen rows in compact output and marks captured rows in full output", async () => {
    await launch(["--es", "case_id", "A22"], ".debug.CaseScenarioActivity");
    const compact = tree();
    expect(compact).not.toContain("原生列表项 30");
    expect(compact).toMatch(/\+\d+ below/);

    const full = museJson("tree", "--full", "--format", "json").body.data;
    const row = flatten(full.tree).find((node) => node.text === "原生列表项 30");
    expect(row?.visibility).toEqual({ kind: "offscreen", direction: "below" });

    await launch(["--es", "case_id", "A23"], ".debug.CaseScenarioActivity");
    const lazy = museJson("tree", "--full", "--format", "json").body.data;
    expect(flatten(lazy.tree).some((node) => node.testId === "a23-item-50")).toBe(false);
  });

  async function nativeCase(id: string) {
    await launch(["--es", "case_id", id], ".debug.CaseScenarioActivity");
    const yaml = tree();
    const { snapshotId, snapshotPath } = parseYaml(yaml);
    const full = JSON.parse(readFileSync(snapshotPath, "utf8"));
    expect(full.snapshotId).toBe(snapshotId);
    const nodes = flatten(full.tree);
    const named = (name: string) =>
      requireNode(
        nodes.find((n) => [n.label, n.text, n.hint].includes(name)),
        name,
      );
    return { yaml, nodes, named, snapshotId };
  }

  it("native capabilities distinguish editable fields, read-only buffers and checked text", async () => {
    const { yaml, named } = await nativeCase("B09");
    for (const title of ["可编辑", "自定义输入"]) {
      const field = named(title);
      expect(field.actions).toContain("setText");
      expect(yaml).toMatch(new RegExp(`@${field.id} [^\\n]*setText`));
    }
    for (const title of ["只读", "禁用"]) {
      const field = named(title);
      expect(field.state.enabled).toBe(title !== "禁用");
      expect(field.actions).not.toContain("setText");
      expect(yaml).not.toMatch(new RegExp(`@${field.id} [^\\n]*setText`));
    }
    if (Number(adb(device, "shell", "getprop", "ro.build.version.sdk")) >= 36) {
      const partial = named("部分勾选");
      expect(partial.state.checked).toBeUndefined();
      expect(yaml).not.toMatch(new RegExp(`@${partial.id} [^\\n]*checked`));
    }
    const check = named("备用通知");
    expect(check.state.checked).toBe(false);
    expect(check.label).toBeUndefined();
    expect(yaml).toContain(`@${check.id} [unchecked`);
    tapNode(device, check);
    const changed = flatten(fullSnapshot().tree).find((n) => n.text === "备用通知");
    expect(changed?.state.checked).toBe(true);
    expect(changed?.label).toBe("已开启备用通知");
    tapNode(device, requireNode(changed, "enabled backup notifications"));
    const restored = flatten(fullSnapshot().tree).find((n) => n.text === "备用通知");
    expect(restored?.state.checked).toBe(false);
    expect(restored?.label).toBeUndefined();
  });

  it("native capabilities retain deep virtual descendants and terminate back edges", async () => {
    const { yaml, nodes, named, snapshotId } = await nativeCase("B10");
    const branch = nodes.filter((node) => node.origin === "a11y");
    expect(branch).toHaveLength(32);
    const leaf = named("末级目录");
    expect(leaf.actions).toEqual(["click"]);
    expect(yaml).toContain(`@${leaf.id} [click`);
    const found = museJson("find", "末级目录", "--exact").body.data;
    expect(found.snapshotId).toBe(snapshotId);
    expect(found.matches.map((m: { ref: string }) => m.ref)).toEqual([`@${leaf.id}`]);
    const expanded = museJson("tree", `@${branch[0]?.id}`, "--full", "--format", "json").body.data;
    expect(expanded.snapshotId).toBe(snapshotId);
    expect(flatten(expanded.tree).at(-1)?.id).toBe(leaf.id);
  });

  it("native capabilities separate declared containers, scroll actions and class names", async () => {
    const { named, yaml } = await nativeCase("B11");
    expect(named("静态标题").state.scrollable).toBeUndefined();
    expect(named("静态标题").actions).not.toContain("scroll");
    for (const title of ["空容器", "短内容", "滚动容器声明"]) {
      expect(named(title).state.scrollable).toBe(true);
      expect(named(title).actions).not.toContain("scroll");
    }
    const strip = named("横向内容");
    expect(strip.state.scrollable).toBe(true);
    expect(strip.actions).toContain("scroll");
    expect(yaml).toMatch(new RegExp(`@${strip.id} [^\\n]*scroll`));
    expect(named("列 12").visibility).toMatchObject({ kind: "offscreen", direction: "right" });
    tapNode(device, named("滚到末列"));
    const end = flatten(fullSnapshot().tree);
    expect(end.find((n) => n.text === "列 1")?.visibility).toMatchObject({
      kind: "offscreen",
      direction: "left",
    });
    expect(end.find((n) => n.label === "横向内容")?.actions).toContain("scroll");
  });

  it("native capabilities keep transparent listeners and disabled controls as touch blockers", async () => {
    const { named, yaml } = await nativeCase("B12");
    for (const [target, blocker] of [
      ["触摸监听器下方", "透明监听器"],
      ["禁用遮罩下方", "禁用遮罩"],
    ] as const) {
      const lower = named(target);
      const overlay = named(blocker);
      expect(lower.visibility).toMatchObject({ kind: "blocked", byId: overlay.id });
      expect(yaml).toContain(`blocked? by @${overlay.id}`);
      expect(overlay.actions).toEqual([]);
      tapNode(device, lower);
    }
    expect(named("透明监听器").visibility?.kind).toBe("hidden");
    expect(named("禁用遮罩").state.enabled).toBe(false);
    expect(flatten(fullSnapshot().tree).some((node) => node.text === "已触发")).toBe(false);
  });

  it("prints unchecked after toggling a Compose checkbox", async () => {
    await launch(["--es", "case_id", "A16"], ".debug.CaseScenarioActivity");
    const initial = museJson("tree", "--full", "--format", "json").body.data;
    const checkbox = requireNode(
      flatten(initial.tree).find((node) => node.testId === "a16-checked"),
      "a16-checked",
    );
    expect(checkbox.state.checked).toBe(true);
    tapNode(device, checkbox);
    await sleep(250);

    const unchecked = museJson("tree", "--full", "--format", "json").body.data;
    const uncheckedNode = requireNode(
      flatten(unchecked.tree).find((node) => node.testId === "a16-checked"),
      "a16-checked",
    );
    expect(uncheckedNode.state.checked).toBe(false);
    expect(tree("--full")).toContain("unchecked");

    tapNode(device, uncheckedNode);
    await sleep(250);
    const checked = museJson("tree", "--full", "--format", "json").body.data;
    expect(flatten(checked.tree).find((node) => node.testId === "a16-checked")?.state.checked).toBe(
      true,
    );
    expect(tree("--full")).toContain("checked");
  });

  it.each([
    { id: "A30", openLabel: "打开原生 Dialog", dialogLabel: "原生 Dialog" },
    { id: "A31", openLabel: "打开 Compose Dialog", dialogLabel: "Compose Dialog" },
  ])(
    "modal $id blocks the underlying button until dismissed",
    async ({ id, openLabel, dialogLabel }) => {
      await launch(["--es", "case_id", id], ".debug.CaseScenarioActivity");
      if (id === "A31") {
        let nodes = flatten(fullSnapshot().tree);
        const openPopup = requireNode(
          nodes.find((node) => node.text === "打开 Compose Popup"),
          "打开 Compose Popup",
        );
        tapNode(device, openPopup);
        await sleep(500);

        nodes = flatten(fullSnapshot().tree);
        const popupItem = requireNode(
          nodes.find((node) => node.text === "Popup 菜单项"),
          "Popup 菜单项",
        );
        tapNode(device, popupItem);
        await sleep(500);
        expect(flatten(fullSnapshot().tree).some((node) => node.text === "Popup 菜单项")).toBe(
          false,
        );
      }

      const initial = museJson("tree", "--full", "--format", "json").body.data;
      const openButton = requireNode(
        flatten(initial.tree).find((node) => node.text === openLabel),
        openLabel,
      );
      tapNode(device, openButton);
      await sleep(1_200);

      let current = fullSnapshot();
      let nodes = flatten(current.tree);
      expect(nodes.some((node) => node.text === dialogLabel)).toBe(true);
      expect(nodes.find((node) => node.text === "底层点击次数：0")).toBeDefined();
      const activityPage = current.pages?.find(
        (entry: { simpleName: string }) => entry.simpleName === "CaseScenarioActivity",
      );
      const activityRoot = nodes.find((node) => node.id === activityPage?.rootId);
      expect(activityRoot?.visibility?.kind).toBe("blocked");

      const underlyingButton = requireNode(
        nodes.find((node) => node.text === "点击底层按钮"),
        "点击底层按钮",
      );
      tapNode(device, underlyingButton);
      await sleep(500);
      current = fullSnapshot();
      nodes = flatten(current.tree);
      expect(
        nodes.some((node) => node.text === "原生 Dialog" || node.text === "Compose Dialog"),
      ).toBe(true);
      expect(nodes.find((node) => node.text === "底层点击次数：0")).toBeDefined();
      const blockedPage = current.pages?.find(
        (entry: { simpleName: string }) => entry.simpleName === "CaseScenarioActivity",
      );
      const blockedRoot = nodes.find((node) => node.id === blockedPage?.rootId);
      expect(blockedRoot?.visibility?.kind).toBe("blocked");

      const closeButton = requireNode(
        nodes.find((node) => node.text === "关闭弹窗"),
        "关闭弹窗",
      );
      tapNode(device, closeButton);
      await sleep(700);
      current = fullSnapshot();
      nodes = flatten(current.tree);
      expect(nodes.some((node) => node.text === dialogLabel)).toBe(false);
      const refreshedPage = current.pages?.find(
        (entry: { simpleName: string }) => entry.simpleName === "CaseScenarioActivity",
      );
      const refreshedRoot = nodes.find((node) => node.id === refreshedPage?.rootId);
      expect(refreshedRoot?.visibility?.kind).not.toBe("blocked");

      const refreshedButton = requireNode(
        nodes.find((node) => node.text === "点击底层按钮"),
        "点击底层按钮",
      );
      tapNode(device, refreshedButton);
      await sleep(350);
      current = fullSnapshot();
      expect(flatten(current.tree).some((node) => node.text === "底层点击次数：1")).toBe(true);
    },
  );
  if (process.env.MUSE_E2E_FLUTTER === "1")
    describe("Flutter", () => {
      const app = "dev.mobileuse.snapshot_demo";
      const reportFile = process.env.MUSE_FLUTTER_REPORT;
      const samples: Record<
        string,
        { yaml: string; full: unknown; png: string; evidence?: unknown; measurements?: unknown }
      > = {};
      const screenshot = () =>
        execFileSync("adb", ["-s", device, "exec-out", "screencap", "-p"], {
          maxBuffer: 16 * 1024 * 1024,
        });

      function snapshot(key: string, evidence?: unknown, yaml = tree("--app", app)) {
        const { snapshotId, snapshotPath } = parseYaml(yaml);
        const full = JSON.parse(readFileSync(snapshotPath, "utf8"));
        expect(full.snapshotId).toBe(snapshotId);
        const png = reportFile ? screenshot() : undefined;
        if (png) samples[key] = { yaml, full, png: png.toString("base64"), evidence };
        return { yaml, full, snapshotId, snapshotPath, png };
      }

      beforeAll(() => {
        adb(device, "shell", "am", "force-stop", APP_ID);
        adb(
          device,
          "install",
          "-r",
          join(ROOT, "e2e/flutter/build/snapshot_demo/build/app/outputs/flutter-apk/app-debug.apk"),
        );
      });
      afterAll(() => {
        adb(device, "shell", "am", "force-stop", app);
        if (reportFile) {
          const api = adb(device, "shell", "getprop", "ro.build.version.sdk").trim();
          writeFileSync(reportFile, stringifyJson({ device, api, samples }, false));
        }
      });

      async function capture(scene: string, key = scene) {
        adb(
          device,
          "shell",
          "am",
          "start",
          "-S",
          "-W",
          "--es",
          "scene",
          scene,
          "-n",
          `${app}/.MainActivity`,
        );
        await expect
          .poll(
            () =>
              museJson("apps", "-d", device).body.data.apps.some(
                (entry: { appId: string }) => entry.appId === app,
              ),
            { timeout: 20000 },
          )
          .toBe(true);
        const args = ["--app", app];
        const yaml = await captureFlutterTree((timeout) =>
          muse("tree", "--format", "yaml", ...args, "--timeout", `${timeout}ms`),
        );
        checkSnapshot(parseYaml(yaml), args);
        const result = snapshot(key, undefined, yaml);
        const { full, snapshotId, snapshotPath } = result;
        const nodes = flatten(full.tree);
        const byClass = (name: string) => nodes.filter((n) => n.simpleName === name);
        const expand = (id: number) => {
          const data = museJson("tree", `@${id}`, "--full", "--format", "json", "--app", app).body
            .data;
          expect(data).toMatchObject({ snapshotId, snapshotPath });
          expect(data.tree[0].id).toBe(id);
          return data.tree[0];
        };
        return { ...result, nodes, byClass, expand };
      }

      it("retains product groups, nested actions and searchable folded nodes", async () => {
        const { yaml, byClass, nodes, expand, snapshotId, snapshotPath } = await capture("groups");
        expect(yaml.match(/ProductCard @/g)).toHaveLength(2);
        expect(yaml).toMatch(/\+\d+ folded/);
        for (const [i, card] of byClass("ProductCard").entries()) {
          const entries = flatten([card]);
          expect(entries.flatMap((n) => (n.text ? [n.text] : []))).toEqual([
            i === 0 ? "键盘" : "鼠标",
            "¥299",
            "加入购物车",
            "详情",
            "收藏",
          ]);
          expect(
            entries.filter((n) => n.actions.includes("click")).map((n) => n.simpleName),
          ).toEqual(["ElevatedButton", "GestureDetector", "TextButton"]);
        }
        expect(nodes.find((n) => n.text === "保留隐藏内容")?.visibility?.kind).toBe("hidden");
        expect(yaml).not.toContain("InkWell");
        const ink = requireNode(byClass("InkWell")[0], "InkWell");
        const found = museJson("find", "--class", "InkWell", "--app", app).body.data;
        expect(found).toMatchObject({ snapshotId, snapshotPath });
        expect(found.matches[0].ref).toBe(`@${ink.id}`);
        expect(expand(ink.id).simpleName).toBe("InkWell");
      });

      it("reports actual editability and focus without focusing a field on capture", async () => {
        const initial = await capture("form");
        const { yaml, byClass } = initial;
        const checkFields = (
          view: { yaml: string; full: { tree: RawNode[] } },
          focused?: string,
        ) => {
          const fields = flatten(view.full.tree).filter((n) => n.simpleName === "TextField");
          expect(fields.map((n) => n.hint)).toEqual(["邮箱", "姓名", "只读", "停用"]);
          for (const field of fields) {
            const editable = field.hint === "邮箱" || field.hint === "姓名";
            const disabled = field.hint === "停用";
            const line = view.yaml.split("\n").find((l) => l.includes(`TextField @${field.id} `));
            expect(field.state.enabled).toBe(!disabled);
            expect(field.state.focused).toBe(field.hint === focused);
            expect(field.actions.includes("setText")).toBe(editable);
            expect(line).toContain(`hint="${field.hint}"`);
            expect(line?.includes("disabled")).toBe(disabled);
            expect(line?.includes("focused")).toBe(field.hint === focused);
            expect(line?.includes("setText")).toBe(editable);
            expect(flatten([field]).flatMap((n) => n.actions)).toEqual([...new Set(field.actions)]);
          }
          return fields;
        };
        const fields = checkFields(initial);
        expect(yaml).toMatch(/OutlinedButton @\d+ \[disabled[^\n]*\n +.*Text @.*"禁用"/);
        const disabled = byClass("OutlinedButton")[0];
        expect(disabled?.actions).toEqual([]);
        expect(disabled?.text).toBeUndefined();
        expect(yaml).toContain('hint="邮箱"');
        expect(yaml).toMatch(/Switch @\d+ \[checked/);
        const icon = requireNode(byClass("IconButton")[0], "selected button");
        expect(yaml).toContain(`IconButton @${icon.id} [selected, click`);
        expect(
          flatten([icon])
            .filter((n) => n.actions.includes("click"))
            .map((n) => n.id),
        ).toEqual([icon.id]);
        expect(icon.children?.length).toBeGreaterThan(0);
        tapNode(device, requireNode(fields[0], "default focus"));
        await sleep(750);
        const next = checkFields(snapshot("focused"), "邮箱");
        tapNode(device, requireNode(next[1], "explicit focus"));
        await sleep(500);
        checkFields(snapshot("explicit"), "姓名");
      });

      it("maps independent, merged and excluded semantics across widget libraries", async () => {
        const { byClass, yaml, nodes, expand } = await capture("capabilities");
        for (const name of ["FilledButton", "CupertinoButton"]) {
          const button = requireNode(byClass(name)[0], name);
          expect(button.actions).toEqual(["click"]);
          expect(yaml).toContain(`${name} @${button.id} [click`);
        }
        const custom = requireNode(
          nodes.find((n) => n.label === "自绘"),
          "painted control",
        );
        expect(custom.actions).toEqual(["click", "longClick"]);
        expect(yaml).toContain(`@${custom.id} [label="自绘", click, longClick`);
        for (const name of ["Switch", "CupertinoSwitch"]) {
          const toggle = requireNode(byClass(name)[0], name);
          expect(toggle.state.checked).toBe(false);
          expect(toggle.actions).toEqual(["click"]);
          expect(yaml).toContain(`@${toggle.id} [unchecked, click`);
        }
        expect(
          nodes.filter((n) => n.state.checked === false && n.actions.includes("click")),
        ).toHaveLength(4);
        const editor = requireNode(byClass("CupertinoTextField")[0], "Cupertino editor");
        expect(editor.actions).toContain("setText");
        expect(editor.state.focused).toBe(false);
        const checks = byClass("Checkbox");
        expect(checks[0]?.state.checked).toBe(false);
        expect(checks[1]?.state.checked).toBeUndefined();
        expect(checks[2]?.state).toMatchObject({ enabled: false, checked: true });
        expect(checks[2]?.actions).toEqual([]);
        expect(byClass("Slider")[0]?.value).toMatch(/50/);
        const merged = requireNode(
          byClass("MergeSemantics").find((n) => n.state.checked === true),
          "merged control",
        );
        expect(merged.actions).toEqual(["click"]);
        expect(flatten([expand(merged.id)]).flatMap((n) => n.actions)).toEqual(["click"]);
        const excluded = requireNode(
          byClass("ExcludeSemantics").find((n) => flatten([n]).some((c) => c.text === "排除语义")),
          "excluded control",
        );
        expect(flatten([excluded]).flatMap((n) => n.actions)).toEqual([]);
        const card = requireNode(
          nodes.find((n) => n.testId === "card"),
          "parent action",
        );
        expect(card.actions).toEqual(["click", "longClick"]);
        expect(
          flatten([card])
            .filter((n) => n.actions.includes("click"))
            .map((n) => n.simpleName),
        ).toEqual(["GestureDetector", "TextButton"]);
      });

      it("preserves scroll actions at both ends of both axes and distinguishes short content", async () => {
        const initial = await capture("axes");
        function verify(view: { yaml: string; full: { tree: RawNode[] } }) {
          const nodes = flatten(view.full.tree);
          for (const id of ["horizontal", "vertical", "empty", "short"]) {
            const host = requireNode(
              nodes.find((n) => n.testId === id),
              id,
            );
            const canScroll = id === "horizontal" || id === "vertical";
            expect(host.state.scrollable, id).toBe(true);
            expect(host.actions, id).toEqual(canScroll ? ["scroll"] : []);
            const line = view.yaml.split("\n").find((l) => l.includes(`@${host.id} `));
            expect(line).toContain(`id="${id}"`);
            expect(line?.includes("scroll")).toBe(canScroll);
          }
          expect(nodes.filter((n) => n.actions.includes("scroll"))).toHaveLength(2);
        }
        verify(initial);
        expect(initial.yaml).toContain("横 0");
        expect(initial.yaml).toContain("格 0");
        tapNode(
          device,
          requireNode(
            initial.nodes.find((n) => n.text === "滚至末尾"),
            "jump",
          ),
        );
        await sleep(450);
        const end = snapshot("ends");
        verify(end);
        expect(end.yaml).toContain("横 7");
        expect(end.yaml).toContain("格 17");
      });

      it("keeps pointer interception independent of enabled state and semantic actions", async () => {
        const { nodes, expand } = await capture("touch");
        for (const name of ["AbsorbPointer", "FilledButton", "Listener", "IgnorePointer"]) {
          const target = requireNode(
            nodes.find(
              (n) =>
                n.simpleName === "FilledButton" &&
                flatten([n]).some((c) => c.text === `底层 ${name}`),
            ),
            name,
          );
          expect(target.actions).toEqual(["click"]);
          tapNode(device, target);
          if (name === "IgnorePointer") {
            expect(target.visibility).toBeUndefined();
            continue;
          }
          expect(target.visibility).toMatchObject({ kind: "blocked", byName: name });
          if (target.visibility?.kind !== "blocked") throw new Error(name);
          const blocker = expand(target.visibility.byId);
          expect(blocker.simpleName).toBe(name);
          expect(blocker.visibility.kind).toBe("hidden");
          expect(blocker.actions).toEqual([]);
          if (name === "FilledButton") expect(blocker.state.enabled).toBe(false);
        }
        await sleep(350);
        expect(snapshot("tapped").yaml).toContain('"已触发 IgnorePointer"');
      });

      it("resolves a hidden blocker in the frozen tree", async () => {
        const { yaml, byClass, expand } = await capture("stack");
        const blocker = requireNode(byClass("FilledButton")[0], "transparent button");
        const text = muse("tree", `@${byClass("RootWidget")[0]?.id}`, "--app", app);
        expect(text.code, text.stdout).toBe(0);
        expect(text.stdout).toContain(`blocked by @${blocker.id}`);
        expect(text.stdout).not.toContain("(FilledButton)");
        expect(yaml).toContain(`blocked by @${blocker.id} (FilledButton)`);
        expect(yaml).toMatch(/\+\d+ hidden/);
        expect(yaml).not.toContain("透明拦截");
        expect(expand(blocker.id).visibility.kind).toBe("hidden");
      });

      it("distinguishes cached rows from unbuilt rows", async () => {
        const { nodes, yaml, byClass } = await capture("list");
        const list = requireNode(byClass("ListView")[0], "scroll host");
        expect(list.state.scrollable).toBe(true);
        expect(list.actions).toEqual(["scroll"]);
        expect(yaml).toContain(`ListView @${list.id} [scroll`);
        expect(nodes.find((n) => n.text === "Item 0")?.visibility?.kind).toBe("offscreen");
        expect(nodes.some((n) => n.text === "Item 499")).toBe(false);
        expect(yaml).toMatch(/\+\d+ above/);
        expect(yaml).toMatch(/\+\d+ below/);
      });

      it.each(["dialog", "sheet", "overlay"])("resolves blockers in %s", async (scene) => {
        const { byClass, yaml } = await capture(scene);
        expect(byClass("MaterialApp")[0]?.actions).toEqual([]);
        const blocked = byClass("ElevatedButton").filter((n) => n.visibility?.kind === "blocked");
        if (scene === "overlay") expect(blocked.length).toBeGreaterThan(0);
        else {
          expect(blocked).toHaveLength(5);
          expect(
            blocked.some(
              (n) => n.visibility?.kind === "blocked" && n.visibility.byName === "ModalBarrier",
            ),
          ).toBe(true);
        }
        expect(byClass("FilledButton")[0]?.visibility).toBeUndefined();
        if (scene === "dialog") {
          expect(byClass("FloatingActionButton")[0]?.visibility?.kind).toBe("blocked");
          expect(byClass("TextButton")[0]?.visibility).toBeUndefined();
          expect(yaml).toContain("保存修改？");
        } else expect(yaml).toContain(scene === "sheet" ? "应用筛选" : "浮层操作");
      });

      it("clips native children at the Flutter viewport", async () => {
        const { nodes, yaml, full, snapshotId, snapshotPath, expand } =
          await capture("native-clip");
        const viewport = requireNode(
          nodes.find((n) => n.testId === "native-viewport"),
          "viewport",
        );
        const edge = viewport.bounds.y + viewport.bounds.height;
        const rows = nodes.filter((n) => n.origin === "view" && n.text?.includes("组 · "));
        expect(rows.map((row) => row.text)).toEqual([
          "第一组 · 上",
          "第一组 · 下",
          "第二组 · 上",
          "第二组 · 下",
          "第三组 · 上",
          "第三组 · 下",
        ]);
        expect(
          rows.every(
            (row) =>
              row.bounds.height > 0 && row.bounds.y + row.bounds.height <= full.screen.height,
          ),
        ).toBe(true);
        expect(rows.map((row) => row.bounds.y < edge)).toEqual([
          true,
          true,
          true,
          false,
          false,
          false,
        ]);
        expect(rows.map((row) => row.visibility?.kind)).toEqual([
          undefined,
          undefined,
          undefined,
          "offscreen",
          "offscreen",
          "offscreen",
        ]);
        for (const row of rows.slice(0, 3)) expect(yaml).toContain(row.text);
        for (const row of rows.slice(3)) {
          expect(yaml).not.toContain(row.text);
          expect(row.visibility).toMatchObject({ direction: "below" });
        }
        const clipped = requireNode(rows[3], "partially clipped group");
        expect(expand(clipped.id)).toMatchObject({
          text: clipped.text,
          visibility: clipped.visibility,
        });
        expect(museJson("find", "第二组 · 下", "--app", app).body.data).toMatchObject({
          snapshotId,
          snapshotPath,
          matches: [{ ref: `@${clipped.id}`, visibility: "offscreen(below)" }],
        });
      });

      it.each(["hybrid", "dual"])("matches %s screenshot within 2 px", async (scene) => {
        const { full, yaml, png } = await capture(scene);
        if (scene === "hybrid") expect(yaml).toContain("Android / Native host");
        const measurements = verifyPixels(scene, full, png ?? screenshot());
        if (samples[scene]) samples[scene].measurements = measurements;
      });

      it("recovers after a slow engine replacement with a custom binding and Zone", async () => {
        const { nodes, snapshotId } = await capture("dual", "rebuild");
        const primary = requireNode(
          nodes.find((n) => n.text === "dual-A"),
          "restart button",
        );
        const pid = adb(device, "shell", "pidof", app);
        tapNode(device, primary);
        const refresh = () => museJson("tree", "--format", "json", "--app", app).body;
        let pending: unknown;
        await expect
          .poll(() => (pending = refresh().error), { timeout: 5000 })
          .toMatchObject({
            code: "NOT_FOUND",
            message: "Flutter snapshot channel not ready",
          });
        await expect.poll(() => refresh().ok, { timeout: 20000, interval: 500 }).toBe(true);
        const next = snapshot("rebuilt", pending);
        expect(next.snapshotId).not.toBe(snapshotId);
        expect(adb(device, "shell", "pidof", app)).toBe(pid);
        const { full } = next;
        const hosts = flatten(full.tree).filter((n) => n.simpleName === "FlutterView");
        expect(hosts).toHaveLength(2);
        for (const [i, tag] of ["dual-A", "dual-C"].entries()) {
          const subtree = flatten([requireNode(hosts[i], tag)]);
          expect(subtree.some((n) => n.text === `Snapshot / ${tag}`)).toBe(true);
          const mount = requireNode(
            subtree.find((n) => n.ext?.platformViewId === 0),
            tag,
          );
          expect(mount.children?.map((n) => n.text)).toContain(`Android TextView #0 ${tag}`);
        }
        expect(flatten(full.tree).some((n) => n.text?.includes("dual-B"))).toBe(false);
      });

      it("keeps the published snapshot through navigation", async () => {
        const { nodes, expand, full, snapshotPath } = await capture("transition");
        const old = requireNode(
          nodes.find((n) => n.text === "旧页面"),
          "old page",
        );
        tapNode(device, old);
        await sleep(700);
        expect(expand(old.id).text).toBe("旧页面");
        expect(snapshot("navigated").yaml).toContain("新页面");
        checkJson(JSON.parse(readFileSync(snapshotPath, "utf8")), full);
        expect(museJson("tree", `@${old.id}`, "--app", app).body.error.code).toBe("STALE_REF");
      });

      it.each(["2s", "700ms"])("rejects delayed replies with a %s CLI budget", async (budget) => {
        const { nodes } = await capture("timeout", `timeout-${budget}`);
        const pause = requireNode(
          nodes.find((n) => n.text === "暂停"),
          "pause button",
        );
        tapNode(device, pause);
        const failed = museJson("tree", "--app", app, "--timeout", budget, "--format", "json").body;
        expect(failed.error?.code).toBe("TIMEOUT");
        expect(museJson("tree", `@${pause.id}`, "--app", app).body.error.code).toBe("STALE_REF");
        await sleep(3200);
        expect(museJson("tree", `@${pause.id}`, "--app", app).body.error.code).toBe("STALE_REF");
        const next = snapshot(`recovered-${budget}`, failed.error);
        await sleep(350);
        const found = museJson("find", "暂停", "--app", app).body.data;
        expect(found.snapshotId).toBe(next.snapshotId);
        expect(found.matches).toHaveLength(1);
      });
    });
});
