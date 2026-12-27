import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, test } from "vitest";
import { loadScenarios } from "../shared/scenarios.ts";
import {
  checkedDiff,
  dataFile,
  type Item,
  type Json,
  one,
  ref,
  run,
  saved,
  tagged,
  walk,
} from "./fixture.ts";
import { device, install, sim, waitApp } from "./host.ts";
import { swiftuiClickTargets } from "./interactions.ts";

beforeAll(() => {
  install(device, "Demo");
});

// The first simctl launch alone took 121 s on the hosted iOS 18.5 runner.
test(
  "compact input diff and JSON share the last observed baseline",
  () =>
    run("Demo", ["-scenario", "state"], ({ capture, mobileuse, query, target }) => {
      const id = ref(one(capture(true).nodes.filter((n) => n.text === "切换节点")));
      const result = mobileuse.raw("tap", id, ...target);
      assert.equal(result.code, 0, result.stdout);
      assert(result.stdout.startsWith(`tap ${id} sent\nsnapshotId: `), result.stdout);
      const snapshotId = result.stdout.match(/^snapshotId: (.+)$/m)?.[1];
      assert(snapshotId);
      assert.match(result.stdout, /^diff:$/m);
      assert.match(result.stdout, /当前值：1/);
      const snapshotPath = result.stdout.match(/^snapshotPath: (.+)$/m)?.[1];
      assert(snapshotPath);
      const nodes = walk(saved({ snapshotId, snapshotPath }).tree);
      assert(nodes.some((n) => n.text === "当前值：1"));
      const next = query("key", "ENTER", "--format", "json");
      assert.equal(next.ui.baseSnapshotId, snapshotId);
      assert(walk(saved(next.ui).tree).some((n) => n.text === "当前值：1"));
      const text = query("key", "ENTER", "--format", "text");
      assert.match(text, /^key ENTER sent\nsnapshotId: /);
      assert.match(text, /^diff:/m);
    }),
  300_000,
);

test("gesture releases staggered fingers before the next SwiftUI pinch", () =>
  run("Demo", ["-scenario", "transforms"], ({ capture, query, bundle, pid }) => {
    const { nodes, view } = capture(true);
    const file = dataFile(device, bundle, `callbacks-${pid}`);
    rmSync(file, { force: true });
    const stagger = query("gesture", "[[[0,300,600],[200,300,600]],[[0,600,600],[100,600,600]]]");
    assert.equal(stagger.release, "confirmed");
    checkedDiff(stagger, view);
    const pinch = one(
      nodes.filter(
        (item) =>
          item.gesture?.tree.kind === "pinch" &&
          walk([item]).some((child) => child.text === "缩放"),
      ),
    );
    const target = ref(pinch);
    const input = {
      target,
      tracks: [
        [
          [0, 0.15, 0.5],
          [500, -1.5, 0.5],
        ],
        [
          [0, 0.85, 0.5],
          [500, 2.5, 0.5],
        ],
      ],
    };
    const sent = query("run", `return await mobileuse.input.gesture(${JSON.stringify(input)})`);
    assert.equal(sent.target, target);
    assert.equal(sent.release, "confirmed");
    assert.equal(sent.plannedDurationMs, 500);
    assert(sent.actualDurationMs >= 500);
    checkedDiff(sent, stagger.ui);
    assert(readFileSync(file, "utf8").split("、").includes("缩放"));
  }));

test("transform gestures", () =>
  run("Demo", ["-scenario", "transforms"], ({ capture }) => {
    const { nodes, yaml } = capture(true);
    assert.doesNotMatch(yaml, /bounds|hitPath|gesture=|occlusion/);
    assert(nodes.some((n) => n.text === "等待操作"));
    const version = Number(sim("getenv", device, "SIMULATOR_RUNTIME_VERSION").split(".")[0]);
    const pinch = [{ kind: "pinch", minimumScaleDelta: 0.25 }, ["pinch"]],
      rotate = [{ kind: "rotate", minimumAngleDelta: 0.5 }, ["rotate"]];
    const expected = {
      缩放: pinch,
      旋转: rotate,
      擦除: [{ kind: "unknown" }, []],
      组合: [{ kind: "simultaneous" }, []],
      ...(version >= 16 ? { 空间: [{ kind: "tap", count: 2 }, ["doubleClick"]] } : {}),
      ...(version >= 17 ? { 缩放2: pinch, 旋转2: rotate } : {}),
    };
    const found: Record<string, unknown> = {},
      physical = new Set<number>(),
      blockers = new Set<number>();
    for (const n of nodes) {
      for (const b of n.occlusion?.blockers ?? []) blockers.add(b.byId);
      let tree = n.gesture?.tree;
      if (!tree) continue;
      const visible = new RegExp(` ${ref(n)}\\b`).test(yaml);
      if (tree.kind === "physicalButtonPress") {
        assert(!n.actions.length && !n.occlusion && !visible);
        physical.add(n.id);
        continue;
      }
      assert(visible);
      const title = one(walk([n]).filter((c) => c.text)).text;
      if (title === "组合") {
        assert.deepEqual(
          tree.children.map((c: Json) => c.kind),
          ["pinch", "rotate"],
        );
        tree = { kind: tree.kind };
      }
      found[title] = [tree, n.actions];
    }
    assert(physical.size === 2 && [...physical].every((id) => !blockers.has(id)));
    assert.deepEqual(found, expected);
  }));
const tapScenes = loadScenarios("ios", "ios").filter(
  (s) => s.id === "mixed-hosts" || (s.host === "interactions" && s.report),
);
test.each(tapScenes.map((s) => s.id))("%s tap callbacks", (scene) =>
  run("Demo", ["-scenario", scene], async (s) => {
    const { capture, bundle, pid, mobileuse, query, target, expand } = s;
    const { view, full, nodes, tag } = capture(true);
    const file = dataFile(device, bundle, `callbacks-${pid}`);
    rmSync(file, { force: true });
    const events: string[] = [];
    let baseline = view;
    const read = () => (existsSync(file) ? readFileSync(file, "utf8").split("、") : []);
    async function tap(
      n: Item,
      expected: string | null | readonly string[],
      location?: number | { x: number; y: number },
      duration?: number,
    ) {
      let result: Json;
      if (location === undefined) {
        result = duration
          ? query("longpress", ref(n), "--duration", String(duration))
          : query("tap", ref(n));
        assert.equal(result.target, ref(n));
      } else {
        const { x, y, width, height } = n.bounds;
        const point =
          typeof location === "number"
            ? { x: x + Math.round(location * width), y: y + Math.floor(height / 2) }
            : location;
        result = query("tap", `${point.x},${point.y}`);
        assert.deepEqual(result.point, point);
      }
      assert(result.via === "indigo" && result.delivery === "sent");
      baseline = checkedDiff(result, baseline);
      if (!expected) await sleep(550);
      const added = typeof expected === "string" ? expected.split("、") : [];
      const count = Array.isArray(expected) ? 1 : added.length;
      for (
        const end = Date.now() + 3000;
        read().length < events.length + count && Date.now() < end;
      )
        await sleep(20);
      const actual = read();
      assert.deepEqual(actual.slice(0, events.length), events);
      const callbacks = actual.slice(events.length);
      const detail = JSON.stringify({ scene, expected, actual, result });
      if (Array.isArray(expected)) assert(expected.includes(one(callbacks)), detail);
      else assert.deepEqual([...callbacks].sort(), added.sort(), detail);
      events.push(...actual.slice(events.length));
      return result.point;
    }
    const runtime = sim("getenv", device, "SIMULATOR_RUNTIME_VERSION");
    const legacy = runtime.startsWith("16.");
    if (scene === "overlay") await tap(tag("overlay-under"), "上层按钮");
    if (scene === "layers") {
      const shared = nodes.find((n) => n.ios?.geometry === "shared" && !n.touch);
      assert(shared);
      const rejected = mobileuse.raw("tap", ref(shared), ...target);
      const error = JSON.parse(rejected.stdout).error;
      assert(
        (rejected.code === 6 && error.code === "UNSUPPORTED") ||
          (rejected.code === 2 && error.code === "AMBIGUOUS") ||
          (rejected.code === 3 && error.code === "NOT_HITTABLE"),
        rejected.stdout,
      );
      assert.equal(error.data.delivery, "not_sent");
      assert.deepEqual(read(), []);
      for (const [key, name] of Object.entries({
        lowered: "先声明",
        "pass-base": "穿透底层",
        wide: "左侧按钮",
        edge: "右侧按钮",
        "decoration-base": "装饰下方",
      }))
        await tap(tag(key), name);
      await tap(one(nodes.filter((n) => n.text === "左侧按钮")), "左侧按钮");
    }
    if (scene === "regions") {
      const buttons = new Map(
        swiftuiClickTargets(full.tree).map((n) => [walk([n]).find((c) => c.text)?.text, n]),
      );
      const button = (name: string) => {
        const n = buttons.get(name);
        assert(n);
        return n;
      };
      for (const name of ["中央下方", "边缘下方", "孔洞下方", "窄条下方", "圆形下方"])
        await tap(button(name), name);
      // The center lies on a shared edge. UIKit can round the touch to either neighbor.
      const covered = button("联合下方");
      const point = await tap(covered, ["左半", "右半"]);
      const receiver = events.at(-1);
      assert(receiver);
      assert.deepEqual(await tap(covered, receiver, 0.5), point);
      for (const [name, dx, expected] of [
        ["中央下方", 0.5, "中央"],
        ["边缘下方", 0.9, "边缘"],
        ["联合下方", 0.25, "左半"],
        ["联合下方", 0.75, "右半"],
        ["孔洞下方", 0.125, "左"],
        ["圆形下方", 0.5, "圆心"],
        ["窄条下方", 3 / 240, "窄条下方"],
        ["窄条下方", 237 / 240, "窄条下方"],
      ] as const)
        await tap(button(name), expected, dx);
    }
    if (scene === "shapes") {
      for (const name of ["菱形", "奇偶环", "非零环", "曲线", "裁剪"]) {
        await tap(tag(`${name}-shape`), `${name}上层`);
        await tap(tag(`${name}-base`), `${name}底层`);
      }
      await tap(tag("奇偶环-shape"), "奇偶环底层", 0.5);
      await tap(tag("非零环-shape"), "非零环上层", 0.5);
    }
    if (scene === "gestures") {
      for (const [key, expected] of Object.entries({
        priority: "父优先",
        simultaneous: "子点击、父同时",
      })) {
        const candidates = swiftuiClickTargets([tag(key)]);
        assert.equal(candidates.length, 2);
        assert.notEqual(candidates[0]?.id, candidates[1]?.id);
        for (const candidate of candidates) {
          expand(baseline, candidate);
          await tap(candidate, expected);
        }
        await tap(tag(key), expected, 0.5);
      }
      await tap(one(swiftuiClickTargets([tag("exclusive")])), "单击");
      const press = one(walk([tag("press")]).filter((n) => n.actions.includes("longClick")));
      const short = legacy ? null : "轻点",
        point = await tap(press, short);
      assert.deepEqual(await tap(press, "长按", undefined, 800), point);
      assert.deepEqual(await tap(press, short, undefined, 160), point);
    }
    if (scene === "mixed-hosts") {
      function inside(key: string, point: Json) {
        const { x, y, width, height } = tag(key).bounds;
        return x <= point.x && point.x < x + width && y <= point.y && point.y < y + height;
      }
      function verifyButtons() {
        const current = tagged(walk(saved(baseline).tree));
        for (const key of ["inner", "outer", "star"])
          assert.equal(current(key).id, tag(key).id, key);
      }
      async function tapNested(key: "inner" | "star" | "outer") {
        const node = tag(key);
        if (legacy) return tap(node, key === "star" ? "outer" : "outer、inner");
        const nested = key === "star" ? "star" : "inner";
        if (!runtime.startsWith("18.")) return tap(node, nested);
        // On iOS 18 the enclosing Button can win even at the center of
        // its embedded host. Compare against a separate physical tap at
        // the same point, with exactly one callback per gesture.
        const point = await tap(node, [nested, "outer"]);
        const receiver = events.at(-1);
        assert(receiver);
        await tap(node, receiver, point);
        return point;
      }
      const inner = await tapNested("inner");
      assert(inside("inner", inner) && !inside("star", inner));
      verifyButtons();
      assert(inside("star", await tapNested("star")));
      verifyButtons();
      const outer = await tapNested("outer");
      assert(inside("outer", outer) && !inside("inner", outer) && !inside("star", outer));
    }
    await waitApp(mobileuse, device, bundle, pid);
    assert.deepEqual(read(), events);
    rmSync(file);
  }),
);
