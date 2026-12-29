import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect } from "vitest";
import { dataFile, type Item, type Json, one, type Rect, type Session, walk } from "./fixture.ts";
import { gesturePoints, type Point } from "./gesture-points.ts";
import { checkGestureBindings } from "./gestures.ts";
import { device } from "./host.ts";

export function swiftuiClickTargets(roots: Item[]) {
  return walk(roots).filter((n) => n.origin === "swiftui" && n.actions.includes("click"));
}

export interface Touch extends Point {
  actual: string;
  scroll?: { before: number; after: number };
}

const locations: Record<string, [string, number, string, number?][]> = {
  overlay: [["底层按钮", 0.5, "上层按钮"]],
  layers: [
    ["后声明", 0.5, "先声明"],
    ["穿透底层", 0.5, "穿透底层"],
    ["左侧按钮", 0.1, "左侧按钮"],
    ["右侧按钮", 0.5, "右侧按钮"],
    ["装饰下方", 0.5, "装饰下方"],
  ],
  regions: [
    ["中央下方", 0.5, "中央"],
    ["中央下方", 0.15, "中央下方"],
    ["边缘下方", 0.9, "边缘"],
    ["中央下方", 0.85, "中央下方"],
    ["边缘下方", 0.5, "边缘下方"],
    ["联合下方", 0.25, "左半"],
    ["联合下方", 0.75, "右半"],
    ["孔洞下方", 0.5, "孔洞下方"],
    ["孔洞下方", 0.125, "左"],
    ["孔洞下方", 0.875, "右"],
    ["圆形下方", 0.5, "圆心"],
    ["圆形下方", 0.22, "圆形下方", 0.05],
    ["窄条下方", 0.5, "窄条上方"],
    ["窄条下方", 3 / 240, "窄条下方"],
    ["窄条下方", 0.5, "窄条上方"],
    ["窄条下方", 237 / 240, "窄条下方"],
  ],
  shapes: [
    ["菱形", 0.5, "菱形上层"],
    ["菱形", 0.1, "菱形底层", 0.1],
    ["菱形", 0.68, "菱形上层"],
    ["奇偶环", 0.5, "奇偶环底层"],
    ["奇偶环", 0.85, "奇偶环上层"],
    ["奇偶环", 0.04, "奇偶环底层", 0.06],
    ["非零环", 0.5, "非零环上层"],
    ["非零环", 0.04, "非零环底层", 0.06],
    ["非零环", 0.85, "非零环上层"],
    ["曲线", 0.2, "曲线上层", 0.44],
    ["曲线", 0.8, "曲线底层", 0.44],
    ["曲线", 0.8, "曲线上层", 0.9],
  ],
};

function clicks(scene: string, roots: Item[], scale: number) {
  const buttons = swiftuiClickTargets(roots);
  const samples: { path: Json; x: number; y: number }[] = [];
  const expectedHits: boolean[] = [];
  const names = new Map(
    buttons.map((n) => [
      n.id,
      scene === "shapes"
        ? n.testId.replace(/-base$/, "底层").replace(/-shape$/, "上层")
        : one(walk([n]).filter((t) => t.text)).text,
    ]),
  );
  const targets = new Map(buttons.map((n) => [names.get(n.id), n]));
  assert.equal(targets.size, buttons.length);
  const entries = locations[scene];
  assert(entries, scene);
  const points: Point[] = [];
  for (const [title, dx, expected, dy = 0.5] of entries) {
    const node = targets.get(scene === "shapes" ? `${title}底层` : title);
    assert(node, title);
    const evidence = node.occlusion;
    const rect: Rect =
      title === "左侧按钮"
        ? one(walk([node]).filter((n) => n.text === title)).bounds
        : (evidence?.tested ?? node.bounds);
    const x = rect.x + rect.width * dx,
      y = rect.y + rect.height * dy;
    points.push({ x: x / scale, y: y / scale, expected, operation: "tap", ref: node.id });
    if (!evidence) {
      assert.equal(scene, "layers");
      assert.equal(names.get(node.id), expected);
      continue;
    }
    if (evidence.coverage === "path") {
      const blocker = one<{ byId: number }>(evidence.blockers);
      const upper = one(buttons.filter((n) => n.id === blocker.byId));
      const path = upper.hitPath;
      assert.deepEqual(path.clip, rect);
      assert.equal(path.evenOdd, title === "奇偶环");
      assert.deepEqual(evidence.remaining, [rect]);
      assert(!node.visibility);
      if (scene === "shapes") {
        assert.equal(rect.width, 240 * scale);
        assert.equal(rect.height, 80 * scale);
        assert.equal(names.get(upper.id), `${title}上层`);
      }
      samples.push({ path, x, y });
      expectedHits.push(expected === names.get(upper.id));
      continue;
    }
    const contains = (box: Rect) =>
      box.x <= x && x < box.x + box.width && box.y <= y && y < box.y + box.height;
    const hit = evidence.remaining.some(contains)
      ? node
      : one(
          buttons.filter(
            (n) =>
              evidence.blockers.some((b: { byId: number }) => b.byId === n.id) &&
              contains(n.bounds),
          ),
        );
    assert.equal(names.get(hit.id), expected);
  }
  if (scene === "shapes") {
    const top = targets.get("裁剪上层"),
      base = targets.get("裁剪底层");
    assert(top && base);
    const path = top.hitPath,
      clip = path.clip;
    assert.deepEqual(clip, base.occlusion.tested);
    assert.equal(clip.width, 120 * scale);
    assert.equal(top.bounds.width, 240 * scale);
    assert(Math.abs(path.elements[1].coords[0] - clip.x - 240 * scale) <= 1);
    for (const dx of [60, 180])
      samples.push({ path, x: clip.x + dx * scale, y: clip.y + clip.height / 2 });
    expectedHits.push(true, false);
  }
  if (samples.length)
    assert.deepEqual(
      JSON.parse(
        execFileSync("xcrun", ["swift", join(import.meta.dirname, "PathCheck.swift")], {
          input: JSON.stringify(samples.map(({ path, x, y }) => ({ ...path, x, y }))),
          encoding: "utf8",
        }),
      ),
      expectedHits,
    );
  return points;
}

function command({ x, y, operation }: Point, scale: number) {
  const start = `${x * scale},${y * scale}`;
  switch (operation) {
    case "tap":
      return ["tap", start];
    case "double":
      return ["doubletap", start];
    case "hold":
      return ["longpress", start, "--duration", "800"];
    case "vertical":
    case "control":
      return ["swipe", start, "up", "--distance", String(95 * scale)];
    case "drag":
    case "holdDrag":
      return [
        "drag",
        start,
        "right",
        "--distance",
        String(85 * scale),
        "--hold",
        operation === "holdDrag" ? "700" : "50",
      ];
  }
}

export async function observe(s: Session, scene: string, roots: Item[], scale: number, os: string) {
  let points: Point[];
  if (scene === "gestures") {
    const nodes = walk(roots);
    checkGestureBindings(nodes, scale);
    points = gesturePoints(nodes, scale);
  } else points = clicks(scene, roots, scale);
  const file = dataFile(device, s.bundle, `callbacks-${s.pid}`);
  rmSync(file, { force: true });
  const read = () => (existsSync(file) ? readFileSync(file, "utf8").split("、") : []);
  const rows: Touch[] = [];
  let events: string[] = [];
  const firstRow = () =>
    one(walk(s.tree().tree).filter((n) => n.text === "内容 0")).bounds.y / scale;
  for (const p of points) {
    const vertical = p.operation === "vertical" || p.operation === "control";
    const before = vertical ? firstRow() : 0;
    const result = s.query(...command(p, scale));
    assert.equal(result.delivery, "sent");
    assert.equal(result.via, "indigo");
    assert(
      Math.abs(result.point.x - p.x * scale) <= 1 && Math.abs(result.point.y - p.y * scale) <= 1,
    );
    const expected = os.startsWith("16.") && p.expected === "轻点" ? "无回调" : p.expected;
    if (vertical || expected === "无回调") await sleep(550);
    else
      await expect
        .poll(() => read().length)
        .toBeGreaterThanOrEqual(events.length + expected.split("+").length);
    const current = read();
    assert.deepEqual(current.slice(0, events.length), events);
    const callbacks = current.slice(events.length).sort();
    events = current;
    const scroll = vertical ? { before, after: firstRow() } : undefined;
    if (scroll && scroll.after < scroll.before) callbacks.push("滚动");
    const actual = callbacks.join("+") || "无回调";
    if (p.operation === "vertical") assert(["纵拖", "滚动", "纵拖+滚动"].includes(actual), actual);
    else assert.equal(actual, expected, JSON.stringify(p));
    rows.push({ ...p, actual, ...(scroll && { scroll }) });
  }
  assert.deepEqual(read(), events);
  return rows;
}
