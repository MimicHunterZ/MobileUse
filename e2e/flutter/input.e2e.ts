import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { afterAll, expect } from "vitest";
import { parseMobileUseJson } from "../shared/cli.ts";
import {
  api,
  catalog,
  checkDiff,
  device,
  flatten,
  ios,
  launch,
  mobileuse,
  oneNode,
  open,
  read,
  refresh,
  requireNode,
  runScenes,
  target,
  testScene,
  via,
} from "./fixture.ts";

afterAll(() => mobileuse?.close());

type Point = { x: number; y: number };
const xy = ({ x, y }: Point) => `${x},${y}`;
const ref = ({ id }: RawNode) => `@${id}`;
const received = (expected: string[]) =>
  expect.poll(read, { timeout: 5000, interval: 50 }).toEqual(expected);
const pointTap = (point: Point) =>
  expect(checkDiff(mobileuse("tap", xy(point), ...target))).toMatchObject({
    point,
    delivery: "sent",
  });

for (const { id: scene } of catalog.filter((item) => item.id.startsWith("mixed-"))) {
  testScene(scene, async (entry) => {
    let view = await open(entry);
    const events: string[] = [];
    async function check(node: RawNode, expected: string, point?: Point) {
      if (point) pointTap(point);
      else view.tap(node);
      events.push(expected);
      await received(events);
    }
    if (scene === "mixed-reverse") {
      const button = view.tagged("target");
      const { x, y, width, height } = button.bounds;
      const center = y + Math.floor(height / 2);
      await check(button, "cover", { x: x + Math.floor(width / 2), y: center });
      await check(button, "D", { x: x + Math.round(width * 0.3), y: center });
      await check(button, "D");
      if (!ios) {
        const shields = view.nodes.filter((n) => n.text === "side" || n.text === "cover");
        expect(shields).toHaveLength(3);
        expect(new Set(button.touch?.blockerIds)).toEqual(new Set(shields.map((n) => n.id)));
      }
      view.current(button);
      return;
    }
    const key = scene === "mixed-A" ? "A" : "B";
    const button = view.text(key);
    const box = oneNode(
      view.nodes.filter((n) => n.flutter?.platformViewId === 0),
      "mount",
    ).bounds;
    const scale = view.full.screen.scale * (key === "A" ? 0.8 : 1);
    expect(Math.abs(box.width - 360 * scale)).toBeLessThanOrEqual(1);
    const y = box.y + Math.round((key === "A" ? 80 : 200) * scale);
    const blockers = new Set(scene === "mixed-pass" ? [] : [view.tagged("cover").id]);
    let points: Array<[number, string]> = [
      [90, scene === "mixed-full" ? "cover" : key],
      [300, scene === "mixed-pass" ? key : "cover"],
    ];
    if (scene === "mixed-layers") {
      points = [
        [20, "B"],
        [90, "cover"],
        [180, "top"],
      ];
      blockers.add(view.tagged("top").id);
    }
    for (const [offset, event] of points)
      await check(button, event, { x: box.x + Math.round(offset * scale), y });
    for (const label of "ABC") {
      const node = view.text(label);
      await check(node, scene === "mixed-full" && label === "B" ? "cover" : label);
      expect(new Set(node.touch?.blockerIds)).toEqual(label === key ? blockers : new Set());
      if (label !== key || scene === "mixed-pass")
        expect(node.visibility?.kind).not.toBe("blocked");
    }
    view.current(button);
    if (scene === "mixed-B") {
      view.tap(view.text("Shift"));
      await check(button, "B");
      view = await refresh();
      const moved = view.text("B");
      expect(moved.id).toBe(button.id);
      expect(moved.bounds.y).toBeLessThan(button.bounds.y);
      await check(moved, "B");
      expect(moved.touch?.blockerIds).toEqual([view.tagged("cover").id]);
      view.current(moved);
    }
    expect(read()).toEqual(events);
  });
}
testScene("tap", async (entry) => {
  const { tap, tagged } = await open(entry);
  for (const key of ["quarter", "under-partial", "under-navigation", "under-loading", "clipped"])
    tap(tagged(key));
  const old = tagged("row-0");
  const changed = mobileuse("tap", ref(old), ...target);
  expect(checkDiff(changed)).toMatchObject({ target: ref(old), delivery: "sent" });
  const events = read();
  expect(events).toEqual([
    "quarter",
    "under-partial",
    "navigation",
    "loading",
    "clipped",
    expect.stringMatching(/^row-0 /),
    expect.stringMatching(/^row-1 /),
  ]);
  expect(events[5]?.split(" ")[1]).not.toBe(events[6]?.split(" ")[1]);
  const replacement = (await refresh()).tagged("row-1");
  expect(replacement.id).not.toBe(old.id);
  expect(changed.ui.removed).toContain(ref(old));
  expect(changed.ui.added[ref(replacement)]).toMatchObject({ testId: "row-1" });
  expect(mobileuse.error(3, "tap", ref(old), ...target)).toMatchObject({
    code: "STALE_REF",
    data: { delivery: "not_sent" },
  });
  expect(read()).toEqual(events);
});
testScene("doubletap", async (entry) => {
  const view = await open(entry);
  const node = view.tagged("double");
  const result = mobileuse("doubletap", ref(node), ...target);
  expect(checkDiff(result)).toMatchObject({
    target: ref(node),
    delivery: "sent",
    via,
  });
  expect(result.ui.baseSnapshotId).toBe(view.snapshotId);
  await received(["double"]);
  const singles = mobileuse("doubletap", xy(result.point), "--interval", "600", ...target);
  checkDiff(singles);
  expect(singles.ui.baseSnapshotId).toBe(result.ui.snapshotId);
  await received(["double", "single", "single"]);
  view.current(node);
});
testScene("capabilities", async (entry) => {
  const { tap, tagged, text, current } = await open(entry);
  for (const node of [tagged("card"), text("外层详情"), text("独立收藏"), tagged("merged")])
    tap(node);
  current(tagged("card"));
  await received(["detail", "detail", "favorite", "merged"]);
});
testScene("remount", async (entry) => {
  const view = await open(entry);
  const node = view.text("Remount");
  const receipt = mobileuse("tap", ref(node), ...target);
  expect(receipt).toMatchObject({ delivery: "sent", target: ref(node) });
  const failed =
    receipt.ui.kind === "unavailable"
      ? receipt.ui
      : mobileuse.error(7, "tree", "--format", "json", ...target);
  expect(failed).toMatchObject({
    code: "TIMEOUT",
    message: expect.stringContaining("host changed"),
  });
  const evalArgs = ["eval", "--timeout", "30s", ...target, ref(node), "self.mounted"];
  expect(mobileuse.error(3, ...evalArgs)).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });
  expect((await refresh()).text("Remount").id).toBe(node.id);
  expect(mobileuse(...evalArgs)).toEqual({ target: ref(node), thread: "main", value: true });
});
testScene("rotate", async (entry) => {
  let view = await open(entry);
  for (const rotations of [[90, 270], [0]]) {
    // UIKit publishes the new bounds before the rotation animation accepts touches.
    await sleep(500);
    view.tap(view.tagged("rotate"));
    await expect
      .poll(
        async () => {
          view = await refresh();
          const node = view.tagged("rotate");
          const screen = view.full.screen;
          return {
            rotation: screen.rotation,
            visibility: node.visibility,
            centered: Math.abs(node.bounds.x + node.bounds.width / 2 - screen.width / 2) <= 1,
          };
        },
        { timeout: 10000 },
      )
      .toEqual({
        rotation: expect.toBeOneOf(rotations),
        visibility: undefined,
        centered: true,
      });
  }
  await received(["portrait", "landscape"]);
});
testScene("scaled", async (entry) => {
  const view = await open(entry);
  const thin = view.tagged("thin");
  expect(view.tap(thin).x).toBe(81);
  view.current(thin);
  await received(["thin"]);
});
testScene("dual", async (entry) => {
  let view = await open(entry);
  function markers(names: string) {
    const hosts = view.byClass("FlutterView").sort((a, b) => a.bounds.y - b.bounds.y);
    expect(hosts).toHaveLength(names.length);
    return hosts.map((host, i) => {
      const nodes = flatten([host]);
      expect(nodes.some((n) => n.text === `dual-${names[i]}`)).toBe(true);
      const mount = oneNode(
        nodes.filter((n) => n.flutter?.platformViewId === 0),
        "mount",
      );
      const shield = oneNode(
        nodes.filter((n) => n.testId === "dual-cover"),
        "shield",
      );
      expect(mount.children).toHaveLength(1);
      expect(mount.children?.[0]?.touch?.blockerIds).toEqual([shield.id]);
      return {
        host,
        marker: oneNode(
          nodes.filter((n) => n.testId === "marker"),
          "marker",
        ),
      };
    });
  }
  const hosts = markers("AB");
  for (const { marker } of hosts) view.tap(marker);
  const scale = view.full.screen.scale;
  const x = ios ? Math.round(100 * scale) : 260;
  const y = ios ? Math.round(105 * scale) : 280;
  for (const { host } of hosts) pointTap({ x: x + host.bounds.x, y: y + host.bounds.y });
  const restart = mobileuse("tap", ref(view.text("dual-A")), ...target);
  expect(restart.delivery).toBe("sent");
  if (restart.ui.kind === "unavailable") {
    // Engine B may be replaced while its snapshot is in flight, or C may
    // already be attached but not yet have a snapshot channel.
    if (restart.ui.code === "TIMEOUT")
      expect(restart.ui.message).toBe("Flutter host changed during capture");
    else expect(restart.ui.code).toBe("NOT_FOUND");
  }
  await expect.poll(read).toContain("restarted");
  const a = requireNode(hosts[0]?.marker, "A");
  const b = requireNode(hosts[1]?.marker, "B");
  const old = view.snapshotId;
  view = await refresh(2);
  expect(view.snapshotId).not.toBe(old);
  const current = markers("AC");
  expect(current[0]?.marker.id).toBe(a.id);
  view.tap(a);
  const c = requireNode(current[1]?.marker, "C");
  expect(c.id).not.toBe(b.id);
  expect(mobileuse.error(3, "eval", ...target, ref(b), "self.mounted")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(mobileuse.error(3, "tap", ref(b), ...target)).toMatchObject({
    code: expect.toBeOneOf(["STALE_REF", "NOT_HITTABLE"]),
    data: { delivery: "not_sent" },
  });
  view.tap(c);
  view.current(c);
  const events = read();
  const downs = events.filter((e) => e.includes(" ")).map((e) => e.split(" "));
  expect(downs.map((e) => e[0])).toEqual(Array.from("ABABAAC", (name) => `dual-${name}`));
  expect(events.filter((e) => !e.includes(" "))).toEqual([
    "dual-A",
    "dual-B",
    "restarted",
    "dual-A",
    "dual-C",
  ]);
  for (const i of [0, 1, 6]) expect(downs[i]?.slice(1, 3)).toEqual(["0", "1"]);
  for (const entry of downs.slice(2, 4)) {
    expect(Math.abs(Number(entry[3]) * scale - x)).toBeLessThan(1);
    expect(Math.abs(Number(entry[4]) * scale - y)).toBeLessThan(1);
  }
});
testScene("swipe", async (entry) => {
  const view = await open(entry);
  const row = view.tagged("item-1");
  const id = ref(row);
  const receipt = mobileuse("tap", id, ...target);
  const point = receipt.point;
  expect(checkDiff(mobileuse("longpress", id, "--duration", "800", ...target))).toEqual(
    checkDiff(receipt),
  );
  const horizontal = mobileuse("swipe", xy(point), "right", "--distance", "0.25", ...target);
  expect(checkDiff(horizontal)).toMatchObject({ point, end: { y: point.y } });
  expect(horizontal.end.x).toBeGreaterThan(point.x);
  const reverse = mobileuse("swipe", xy(horizontal.end), xy(point), "--duration", "400", ...target);
  expect(checkDiff(reverse)).toMatchObject({ point: horizontal.end, end: point });
  const expected = ["tap 1", "long 1", "horizontal 1", "horizontal 1"];
  await received(expected);
  const { CI138_TRACE: trace } = process.env;
  if (!ios || !trace) throw new Error("Requires an iOS diagnostic run");
  checkDiff(mobileuse("tap", id, ...target));
  checkDiff(mobileuse("longpress", id, "--duration", "800", ...target));
  writeFileSync(`${trace}.pause`, "after-down", { flag: "wx" });
  const delayed = mobileuse("swipe", xy(point), "right", "--distance", "0.25", ...target);
  expect(checkDiff(delayed)).toEqual(checkDiff(horizontal));
  const back = mobileuse("swipe", xy(delayed.end), xy(point), "--duration", "400", ...target);
  expect(checkDiff(back)).toEqual(checkDiff(reverse));
  expected.push("tap 1", "long 1", "long 1", "horizontal 1");
  await received(expected);
  const vertical = mobileuse("swipe", id, "up", ...target);
  expect(checkDiff(vertical)).toMatchObject({
    target: id,
    delivery: "sent",
    via,
  });
  const { point: start, end } = vertical;
  expect(start.x).toBe(end.x);
  expect(start.y).toBeGreaterThan(end.y);
  const box = row.bounds;
  expect(end.y).toBeGreaterThanOrEqual(box.y);
  expect(start.y).toBeLessThan(box.y + box.height);
  await received([...expected, expect.stringMatching(/^offset /)]);
  const events = read();
  const offset = Number(events.at(-1)?.split(" ")[1]);
  expect(offset).toBeGreaterThan(0);
  const livePoint = view.tap(row);
  expect(livePoint.y).toBeLessThan(point.y);
  await received([...events, "tap 1"]);
  pointTap(point);
  const fresh = await refresh();
  expect(fresh.snapshotId).not.toBe(view.snapshotId);
  const moved = fresh.tagged("item-1");
  expect(moved.id).toBe(row.id);
  expect(Math.abs(box.y - moved.bounds.y - offset * view.full.screen.scale)).toBeLessThanOrEqual(1);
  expect(fresh.tap(moved)).toEqual(livePoint);
  const oldIndex = 1 + Math.floor((point.y - moved.bounds.y) / box.height);
  const taps = [...events, "tap 1", `tap ${oldIndex}`, "tap 1"];
  await received(taps);
  const center = mobileuse("swipe", "up", "--distance", "120", ...target);
  expect(checkDiff(center)).toMatchObject({ delivery: "sent", via });
  expect(center.point.y - center.end.y).toBe(120);
  await received([...taps, expect.stringMatching(/^offset /)]);
  expect(Number(read().at(-1)?.split(" ")[1])).toBeGreaterThan(offset);
});

function background(...args: string[]) {
  const child = mobileuse.start(...args, ...target);
  let stdout = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  const done = once(child, "close");
  return {
    async stop() {
      child.kill();
      await done;
    },
    async result() {
      await done;
      return parseMobileUseJson(stdout, args).body;
    },
  };
}
function eventLog() {
  const events: string[] = [];
  async function wait(ready: (lines: string[]) => boolean) {
    let lines: string[] = [];
    await expect
      .poll(
        () => {
          const all = read();
          expect(all.slice(0, events.length)).toEqual(events);
          lines = all.slice(events.length);
          return ready(lines);
        },
        { timeout: 5000, interval: 10 },
      )
      .toBe(true);
    return lines;
  }
  return { events, wait };
}
testScene("longpress", async (entry) => {
  const view = await open(entry);
  const button = view.tagged("press");
  const id = ref(button);
  const next = ref(view.text("Next"));
  const interruptible = ios || api() >= 29;
  const { events, wait } = eventLog();
  async function gesture(action: string, duration?: number, followed = false) {
    const lines = await wait((rows) => rows.length >= (followed ? 4 : 3));
    events.push(...lines);
    if (followed) expect(lines.pop()).toBe("next");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^down /);
    expect(lines).toContain(action);
    const up = lines.find((line) => line.startsWith("up "));
    const elapsed = Number(up?.split(" ")[1]) - Number(lines[0]?.split(" ")[1]);
    if (duration !== undefined) within(elapsed, duration - 20, duration + 150);
    return elapsed;
  }
  const waitDown = async () => expect((await wait((rows) => rows.length > 0))[0]).toMatch(/^down /);
  const tapNext = () =>
    expect(checkDiff(mobileuse("tap", next, ...target))).toMatchObject({ target: next });
  const receipt = mobileuse("tap", id, ...target);
  await gesture("tap");
  const point = receipt.point;
  const sent = checkDiff(receipt);
  expect(checkDiff(mobileuse("longpress", id, "--duration", "800", ...target))).toEqual(sent);
  await gesture("long", 800);
  expect(mobileuse("longpress", xy(point))).toEqual({
    deviceId: device,
    via,
    point,
    delivery: "sent",
  });
  await gesture("long", 1000);
  view.current(button);
  const first = background("longpress", id, "--duration", "1300");
  await waitDown();
  const queued = background("longpress", id);
  await sleep(150);
  await queued.stop();
  const timeout = mobileuse.error(7, "longpress", id, "--timeout", "100ms", ...target);
  expect(timeout.code).toBe("TIMEOUT");
  expect(timeout.data).toEqual({ delivery: "not_sent" });
  tapNext();
  expect(checkDiff((await first.result()).data)).toEqual(sent);
  await gesture("long", 1300, true);
  const interrupted = background("longpress", id, "--duration", "1200");
  await waitDown();
  await sleep(160);
  await interrupted.stop();
  tapNext();
  const elapsed = await gesture(interruptible ? "tap" : "long", undefined, true);
  if (interruptible) expect(elapsed).toBeLessThan(500);
  else expect(elapsed).toBeGreaterThanOrEqual(1180);
  view.current(button);
  const error = mobileuse.error(
    7,
    "longpress",
    id,
    "--duration",
    "3000",
    "--timeout",
    "1500ms",
    ...target,
  );
  expect(error).toMatchObject({ code: "TIMEOUT", data: { delivery: "unknown" } });
  expect(interruptible ? ["confirmed", "unknown"] : ["unknown"]).toContain(error.data.release);
  tapNext();
  const delayed = await gesture("long", undefined, true);
  if (interruptible) expect(delayed).toBeLessThan(2000);
  else expect(delayed).toBeGreaterThanOrEqual(2980);
  view.current(button);
  const fresh = await refresh();
  expect(fresh.snapshotId).not.toBe(view.snapshotId);
  expect(fresh.text(`Holds ${interruptible ? 4 : 5}`)).toBeDefined();
  const old = ref(fresh.tagged("press"));
  expect(old).toBe(id);
  const holding = background("longpress", old, "--duration", "1800");
  await waitDown();
  await launch(entry);
  const disconnected = (await holding.result()).error;
  expect(disconnected).toMatchObject({ code: "DISCONNECTED", data: { delivery: "unknown" } });
  expect(["confirmed", "unknown"]).toContain(disconnected.data.release);
  expect(mobileuse.error(3, "longpress", old, ...target)).toMatchObject({
    code: "STALE_REF",
    data: { delivery: "not_sent" },
  });
});

testScene("gesture", async (entry) => {
  const view = await open(entry);
  const canvas = view.tagged("canvas");
  const id = ref(canvas);
  const { x, y, width, height } = canvas.bounds;
  const { scale } = view.full.screen;
  const { events, wait } = eventLog();
  const trace = async (count: number) => {
    const rows = await wait((rows) => rows.filter((r) => /^(up|cancel) /.test(r)).length >= count);
    events.push(...rows);
    const pointers = rows
      .filter((r) => /^(down|move|up|cancel) /.test(r))
      .map((row) => {
        const [phase, pointer, time, x, y] = row.split(" ");
        return { phase, pointer, time: Number(time), x: Number(x) * scale, y: Number(y) * scale };
      });
    const downs = pointers.filter((p) => p.phase === "down");
    expect(downs).toHaveLength(count);
    expect(new Set(downs.map((p) => p.pointer)).size).toBe(count);
    const paths = downs.map(({ pointer }) => pointers.filter((p) => p.pointer === pointer));
    for (const path of paths) {
      expect(path[0]?.phase).toBe("down");
      expect(path.slice(1, -1).every((p) => p.phase === "move")).toBe(true);
      expect(path.at(-1)?.phase).toMatch(/^(up|cancel)$/);
    }
    return { paths, rows, pointers };
  };
  const invalid = "[[[0,0.5,0.5],[50,0.5,0.5]],[[60,1,0.5],[80,10,0.5]]]";
  expect(mobileuse.error(2, "gesture", id, invalid, ...target)).toMatchObject({
    code: "INVALID_ARGS",
    data: { delivery: "not_sent" },
  });
  expect(read()).toEqual([]);
  const arc = [-1, 1].map((sign) =>
    Array.from({ length: 9 }, (_, i) => {
      const theta = (Math.PI * i) / 16;
      const radius = sign * width * (0.2 + i / 40);
      return [
        i * 70,
        0.5 + (radius * Math.cos(theta)) / width,
        0.5 + (radius * Math.sin(theta)) / height,
      ];
    }),
  );
  const input = JSON.stringify({ target: id, tracks: arc });
  const result = mobileuse("run", `return await mobileuse.input.gesture(${input})`, ...target);
  expect(checkDiff(result)).toMatchObject({
    action: "gesture",
    target: id,
    via,
    delivery: "sent",
    release: "confirmed",
    plannedDurationMs: 560,
  });
  expect(result.actualDurationMs).toBeGreaterThanOrEqual(560);
  expect(result.ui.baseSnapshotId).toBe(view.snapshotId);
  const transform = await trace(2);
  expect(
    transform.rows.some((row) => {
      const [kind, count, zoom, angle] = row.split(" ");
      return kind === "scale" && count === "2" && Number(zoom) > 1.4 && Math.abs(Number(angle)) > 1;
    }),
    transform.rows.join("\n"),
  ).toBe(true);
  for (const path of transform.paths) {
    const first = path[0],
      last = path.at(-1);
    if (!first || !last) throw new Error("Missing gesture samples");
    const sign = Math.sign(first.x - x - width / 2);
    expect(Math.abs(first.x - (x + width * (0.5 + sign * 0.2)))).toBeLessThan(3);
    expect(Math.abs(last.y - (y + height / 2 + sign * width * 0.4))).toBeLessThan(4);
    expect(last.phase).toBe("up");
  }
  const trio = [
    [
      [0, -0.15, 0.5],
      [420, 0.1, 0.5],
    ],
    [
      [100, 0.5, 0.5],
      [320, 0.5, 0.5],
    ],
    [
      [200, 1.15, 0.5],
      [620, 0.9, 0.5],
    ],
  ];
  const sent = mobileuse("gesture", id, JSON.stringify(trio), ...target);
  expect(sent.ui.baseSnapshotId).toBe(result.ui.snapshotId);
  const { paths, pointers } = await trace(3);
  const up = pointers.filter((p) => p.phase === "up").map((p) => p.pointer);
  expect(up).toEqual([paths[1]?.[0]?.pointer, paths[0]?.[0]?.pointer, paths[2]?.[0]?.pointer]);
  expect(
    paths[2]?.some((p) => p.phase === "move" && p.time > (paths[0]?.at(-1)?.time ?? Infinity)),
  ).toBe(true);
  const moving = background(
    "gesture",
    id,
    JSON.stringify(trio.map((track) => track.map(([t, x, y]) => [Number(t) * 6, x, y]))),
  );
  await wait((rows) => rows.filter((r) => r.startsWith("down ")).length === 3);
  await moving.stop();
  expect(mobileuse("tap", id, ...target).delivery).toBe("sent");
  const stopped = await trace(4);
  expect(stopped.pointers.filter((p) => p.phase !== "move").map((p) => p.phase)).toEqual([
    "down",
    "down",
    "down",
    ...Array(3).fill(ios ? "up" : "cancel"),
    "down",
    "up",
  ]);
  expect(stopped.rows.filter((row) => row === "tap")).toHaveLength(1);
  await launch(entry);
  expect(mobileuse.error(3, "gesture", id, JSON.stringify(arc), ...target)).toMatchObject({
    code: "STALE_REF",
    data: { delivery: "not_sent" },
  });
  expect(read()).toEqual([]);
});

testScene("drag", async (entry) => {
  const view = await open(entry);
  const source = view.tagged("source");
  const destination = view.text("Destination");
  const start = ref(source),
    end = ref(destination);
  const { scale, width } = view.full.screen;
  const { events, wait } = eventLog();
  const waitFor = (kind: string) => wait((rows) => rows.some((row) => row.split(" ")[0] === kind));
  async function trace(action?: string) {
    if (action) await waitFor(action);
    const lines = await waitFor("up");
    events.push(...lines);
    const frames = lines.filter((line) => line.includes(" ")).map((line) => line.split(" "));
    expect(frames[0]?.[0]).toBe("down");
    expect(frames.at(-1)?.[0]).toBe("up");
    expect(frames.slice(1, -1).every(([kind]) => kind === "move")).toBe(true);
    if (action) {
      expect(lines.filter((line) => line === action)).toHaveLength(1);
      expect(frames.length).toBeGreaterThan(2);
    }
    const points = frames.map(([, t, x, y]) => ({
      t: Number(t),
      x: Number(x) * scale,
      y: Number(y) * scale,
    }));
    return {
      length: points.length,
      at: (index: number) => {
        const result = points.at(index);
        if (!result) throw new Error(`Missing drag frame ${index}`);
        return result;
      },
    };
  }
  function near(actual: Point, expected: Point) {
    for (const key of ["x", "y"] as const)
      expect(Math.abs(actual[key] - expected[key])).toBeLessThan(2);
  }
  async function check(result: { point: Point; end: Point }, action: string) {
    expect(result).toMatchObject({ delivery: "sent", via });
    const frames = await trace(action);
    near(frames.at(0), result.point);
    near(frames.at(-1), result.end);
    return frames;
  }
  const result = mobileuse(
    "drag",
    start,
    end,
    "--hold",
    "800",
    "--duration",
    "400",
    "--pause",
    "300",
    ...target,
  );
  const sent = checkDiff(result);
  expect(sent).toMatchObject({ target: start, endTarget: end });
  expect(result.ui.baseSnapshotId).toBe(view.snapshotId);
  const frames = await check(result, "held");
  within(frames.at(1).t - frames.at(0).t, 780, 950);
  within(frames.at(-1).t - frames.at(-2).t, 270, 430);
  within(frames.at(-1).t - frames.at(0).t, 1470, 1700);
  near(frames.at(-2), result.end);
  for (const [point, { bounds }] of [
    [result.point, source],
    [result.end, destination],
  ] as const) {
    for (const [axis, size] of [
      ["x", "width"],
      ["y", "height"],
    ] as const) {
      expect(point[axis]).toBeGreaterThanOrEqual(bounds[axis]);
      expect(point[axis]).toBeLessThan(bounds[axis] + bounds[size]);
    }
  }
  const from = xy(result.point),
    to = xy(result.end);
  for (const [a, b] of [
    [from, end],
    [start, to],
    [from, to],
  ] as const) {
    const coordinatesOnly = a === from && b === to;
    const receipt = mobileuse("drag", a, b, ...(coordinatesOnly ? [] : target));
    expect(coordinatesOnly ? receipt : checkDiff(receipt)).toEqual({
      deviceId: device,
      via,
      delivery: "sent",
      point: result.point,
      end: result.end,
      ...(a === start && { target: start }),
      ...(b === end && { endTarget: end }),
    });
    await check(receipt, "dragged");
  }
  const short = mobileuse("drag", from, to, "--duration", "1", ...target);
  const fast = await trace();
  expect(fast.length).toBeGreaterThanOrEqual(3);
  near(fast.at(-2), short.end);
  const relative = mobileuse("drag", start, "down", "--distance", "500", ...target);
  await check(relative, "dragged");
  expect(relative.end).toEqual({ x: result.point.x, y: result.point.y + 500 });
  const invalid = [
    [start, from],
    [start, "right", "--distance", "99999"],
  ];
  if (ios)
    for (let x = 1; x < width; x++) {
      const adjacent = x + 2 ** (Math.floor(Math.log2(x)) - 52);
      if (x / width === adjacent / width) {
        invalid.push([`${x},500`, `${adjacent},500`]);
        break;
      }
    }
  for (const args of invalid) {
    const error = mobileuse.error(2, "drag", ...args, ...target);
    expect(error.code).toBe("INVALID_ARGS");
    expect(error.data).toEqual({ delivery: "not_sent" });
  }
  expect(read()).toEqual(events);
  const holding = background("drag", start, end, "--hold", "4000");
  await waitFor("down");
  await holding.stop();
  const held = await trace();
  expect(held.length).toBe(2);
  expect(held.at(-1).t - held.at(0).t).toBeLessThan(2000);
  near(held.at(-1), result.point);
  const moving = background("drag", start, end, "--duration", "4000");
  await waitFor("move");
  await moving.stop();
  const moved = await trace();
  expect(moved.at(-1).y).toBeGreaterThan(result.point.y);
  expect(moved.at(-1).y).toBeLessThan(result.end.y);
  const error = mobileuse.error(
    7,
    "drag",
    start,
    end,
    "--pause",
    "4000",
    "--timeout",
    "2s",
    ...target,
  );
  expect(error).toMatchObject({ code: "TIMEOUT", data: { delivery: "unknown" } });
  expect(["confirmed", "unknown"]).toContain(error.data.release);
  const timeout = await trace();
  near(timeout.at(-1), result.end);
  expect(timeout.at(-1).t - timeout.at(0).t).toBeLessThan(2500);
  await check(mobileuse("drag", start, end, ...target), "dragged");
  view.current(source);
  const fresh = await refresh();
  expect(fresh.snapshotId).not.toBe(view.snapshotId);
  expect(fresh.tagged("source").id).toBe(source.id);
  expect(fresh.text("Destination").id).toBe(destination.id);
  await check(mobileuse("drag", start, end, ...target), "dragged");
  expect(read()).toEqual(events);
  await launch(entry);
  const stale = mobileuse.error(3, "drag", from, end, ...target);
  expect(stale.code).toBe("STALE_REF");
  expect(stale.data).toEqual({ delivery: "not_sent", ref: end });
  expect(read()).toEqual([]);
});
function within(value: number, min: number, max: number) {
  expect(value).toBeGreaterThanOrEqual(min);
  expect(value).toBeLessThanOrEqual(max);
}

runScenes("input");
