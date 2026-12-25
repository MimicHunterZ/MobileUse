import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { writeReview } from "../review.ts";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { runDirectory, runEnv } from "../shared/run.ts";
import { catalog, type State, screenshotPath } from "./catalog.ts";
import { type Item, one, ref, refreshed, type Session, session } from "./fixture.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";
import { observe } from "./interactions.ts";

const queries: Record<string, string> = {
  mixed: "--id submit",
  transform: "--id clipped",
  profile: "--id profile-merged",
  nested: "--id nested-inner",
  state: "--id state-action",
  lazy: "--id lazy-list",
  scroll: "末尾原生节点 --exact",
  sheet: "打开弹窗 --exact",
  focus: "alice --exact",
  geometry: "--id compound",
  overlay: "--id overlay-under",
  layers: "--id lowered",
  regions: "孔洞下方 --exact",
  shapes: "--id 菱形-base",
  gestures: "--id sequence",
};
const transitions: Record<string, string> = {
  state: "切换节点",
  lazy: "滚到第 11 行",
  scroll: "滚到下方锚点",
  sheet: "打开弹窗",
  focus: "alice",
};
const report = runEnv.MOBILEUSE_E2E_REVIEW;
const requested = runEnv.MOBILEUSE_E2E_CASE;
const selected = catalog.filter(({ id }) => requested === undefined || id === requested);
assert(
  selected.length,
  `Unknown scene ${requested}. Available: ${catalog.map((c) => c.id).join(", ")}`,
);
const cases: { id: string; title: string; group: string; states: State[] }[] = [];
let mobileuse: MobileUse, lock: string, bundle: string;
let current: { model: string; osVersion: string };
beforeAll(() => {
  bundle = install(device, "Demo").bundle;
  mobileuse = createMobileUse();
  current = one(mobileuse("devices").devices.filter((d: { id: string }) => d.id === device));
  lock = mobileuse("lock", "-d", device).lockId;
});
afterAll(async () => {
  try {
    if (lock) mobileuse("unlock", "--lock", lock);
  } finally {
    mobileuse?.close();
  }
  if (!report || cases.length !== selected.length) return;
  const states = cases.flatMap((c) => c.states);
  const touches = states.flatMap((s) => s.touches);
  const correct = touches.filter((t) => t.actual === t.expected).length;
  const summary =
    `${cases.length} 个场景 · ${states.length} 份快照 · ${touches.length} 条真实输入` +
    (touches.length ? ` · 预测一致 ${correct}/${touches.length}` : "");
  await writeReview(report, {
    title: "iOS 快照验收",
    device: current.model,
    os: `iOS ${current.osVersion}`,
    environment: {
      xcode: output("xcodebuild", "-version"),
      minOS: "15.0",
      system: output("sw_vers", "-productVersion"),
    },
    summary,
    cases,
  });
});

type Capture = ReturnType<Session["capture"]>;
function verifyQueries(
  s: Session,
  id: string,
  interactive: boolean,
  { view, pages, nodes, full, yaml }: Capture,
) {
  const query = queries[id]?.split(" ");
  assert(query && pages.length);
  const found = s.query("find", ...query);
  refreshed(view, found);
  const match = one<{ ref: string }>(found.matches);
  const byId = (key: number) => one(nodes.filter((n) => n.id === key));
  const selected = byId(Number(match.ref.slice(1)));
  if (query[0] === "--id") assert.equal(selected.testId, query[1]);
  else assert.equal(selected.text, query[0]);
  const expanded: string[] = [];
  function expand(node: Item, reference: string) {
    assert.deepEqual(s.expand(view, node, reference).screen, full.screen);
    expanded.push(reference);
  }
  expand(selected, match.ref);
  for (const page of pages) expand(byId(page.rootId), ref(page));
  if (interactive) {
    assert.doesNotMatch(yaml, /bounds|hitPath|gesture=|occlusion/);
    assert(nodes.some((n) => n.text === "等待操作"));
    if (id === "overlay") {
      const bindings = nodes.filter((n) => n.gesture);
      assert.equal(bindings.length, 2);
      for (const n of bindings) {
        assert.deepEqual(n.gesture.tree, { kind: "physicalButtonPress" });
        assert.deepEqual(n.actions, []);
        assert.doesNotMatch(yaml, new RegExp(` @${n.id}\\b`));
      }
    }
    for (const blocker of selected.occlusion?.blockers ?? []) s.expand(view, byId(blocker.byId));
  }
  assert.deepEqual(JSON.parse(readFileSync(view.snapshotPath, "utf8")), full);
  return { query, match, expanded };
}
async function change(s: Session, id: string, capture: Capture) {
  const title = transitions[id];
  const target = one(capture.nodes.filter((n) => n.text === title));
  assert.equal(s.query("tap", ref(target)).delivery, "sent");
  const ready = ({ nodes, tag }: Capture) => {
    switch (id) {
      case "state":
        return nodes.some((n) => n.text === "当前值：1");
      case "focus":
        return nodes.some((n) => n.text === "alice" && n.state.focused);
      case "sheet":
        return nodes.some((n) => n.text === "SwiftUI Dialog");
      case "scroll":
        return nodes.some((n) => n.text === "末尾原生节点" && !n.visibility);
      case "lazy":
        return nodes.some(
          (n) =>
            n.text === "懒加载项 10" &&
            !n.visibility &&
            Math.abs(
              n.bounds.y + n.bounds.height / 2 - tag("lazy-list").bounds.y - 24 * capture.scale,
            ) <= 1,
        );
      default:
        throw new Error(id);
    }
  };
  let next: Capture | undefined;
  await expect
    .poll(() => {
      next = s.capture(true);
      return ready(next);
    })
    .toBe(true);
  assert(next);
  return next;
}
for (const { id, title, group, description, samples, host } of selected) {
  test(id, async () => {
    const pid = launch(device, bundle, ["-scenario", id]);
    try {
      await waitApp(mobileuse, device, bundle, pid);
      const s = session(mobileuse, pid, bundle, lock);
      const states: State[] = [];
      let capture = s.capture(true);
      const dir = runDirectory();
      for (const sample of samples) {
        if (states.length) capture = await change(s, id, capture);
        const { nodes, pages, full, yaml, tag, scale } = capture;
        const { key, label } = sample;
        if (report) copyFileSync(capture.view.snapshotPath, join(dir, `${key}.json`));
        const text = (title: string) => one(nodes.filter((n) => n.text === title));
        if (key === "sheet-after") {
          assert(pages.some((p) => p.isPresented));
          assert(!nodes.some((n) => n.actions.includes("drag")));
        }
        for (const n of nodes.filter((n) => n.origin === "swiftui")) {
          assert(
            ["layout", "drawing", "mount", "children", "shared", "unknown"].includes(
              n.ios?.geometry,
            ),
          );
          if (n.ios.geometry === "unknown") assert(n.bounds.width === 0 && n.bounds.height === 0);
        }
        let png = "";
        if (report || ["mixed", "transform"].includes(id)) {
          const file = screenshotPath(key);
          sim("io", device, "screenshot", file);
          if (report) png = readFileSync(file).toString("base64");
        }
        const interactive = host === "interactions";
        const cli = verifyQueries(s, id, interactive, capture);
        const touches = interactive
          ? await observe(s, id, full.tree, scale, current.osVersion)
          : [];
        const state: State = {
          key,
          label,
          full,
          yaml,
          cli,
          png,
          expected: samples.length > 1 ? `${description} · ${label}` : description,
          touches,
          inputRefs: touches.map((t) => t.ref),
        };
        sample.verify({ state, nodes, pages, byId: tag, text, scale });
        states.push(state);
      }
      cases.push({ id, title, group, states });
    } finally {
      sim("terminate", device, bundle);
    }
    await waitApp(mobileuse, device, bundle, null);
  });
}
