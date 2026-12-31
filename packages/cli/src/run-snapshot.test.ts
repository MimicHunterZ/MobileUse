import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type DeviceDiscoveryBackend,
  MobileUseDaemonServer,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon";
import {
  DaemonMethod,
  type JsonValue,
  PROTOCOL_VERSION,
  type RawNode,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
  type TreeGetJsonResult,
  type UiLocateResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished } from "vitest";
import { hello, listen } from "../test/daemon.ts";
import { runCli } from "./index.ts";

const screen = {
  width: 1080,
  height: 2400,
  unit: "px" as const,
  scale: 3,
  rotation: 0 as const,
};

function makeNode(id: number, extra: Partial<RawNode> = {}): RawNode {
  const simpleName = extra.simpleName ?? "View";
  return {
    id,
    className: extra.className ?? `android.widget.${simpleName}`,
    simpleName,
    bounds: { x: 0, y: 0, width: 100, height: 48 },
    state: { enabled: true },
    actions: [],
    origin: "view",
    ...extra,
  };
}

function makeTreeResult(
  roots: RawNode[],
  index = 1,
  extra: Partial<TreeGetJsonResult> = {},
): TreeGetJsonResult {
  const id = `snap_${String(index).padStart(2, "0")}`;
  return {
    snapshotId: id,
    snapshotPath: `/tmp/mobileuse/${id}.json`,
    screen,
    tree: roots,
    ...extra,
  };
}

function makeRichSampleRoots(): RawNode[] {
  return [
    makeNode(1, {
      className: "android.widget.FrameLayout",
      simpleName: "FrameLayout",
      bounds: { x: 0, y: 0, width: 1080, height: 2400 },
      window: { displayId: 0, touchable: true },
      children: [
        makeNode(2, {
          className: "org.wikipedia.WMFLanguageCell",
          simpleName: "WMFLanguageCell",
          origin: "uikit",
          bounds: { x: 0, y: 100, width: 1080, height: 120 },
          ios: { sceneId: "scene-1", windowLevel: 0 },
          ext: { badge: "lang", rank: 1 },
          children: [
            makeNode(3, {
              className: "UIStackView",
              simpleName: "UIStackView",
              origin: "uikit",
              children: [
                makeNode(4, {
                  className: "UILabel",
                  simpleName: "UILabel",
                  origin: "uikit",
                  text: "大马简体",
                }),
                makeNode(5, {
                  className: "UILabel",
                  simpleName: "UILabel",
                  origin: "uikit",
                  text: "简体中文（马来西亚）",
                  hint: "Malaysia",
                }),
              ],
            }),
            makeNode(6, {
              className: "UIButton",
              simpleName: "UIButton",
              origin: "uikit",
              label: "行内菜单",
              actions: ["longClick"],
              actionParams: { longClick: { minimumDurationMs: 500 } },
            }),
          ],
        }),
        makeNode(7, {
          className: "org.wikipedia.WMFLanguageCell",
          simpleName: "WMFLanguageCell",
          origin: "uikit",
          bounds: { x: 0, y: 220, width: 1080, height: 120 },
          children: [
            makeNode(8, {
              className: "UIStackView",
              simpleName: "UIStackView",
              origin: "uikit",
              children: [
                makeNode(9, {
                  className: "UILabel",
                  simpleName: "UILabel",
                  origin: "uikit",
                  text: "简体",
                }),
                makeNode(10, {
                  className: "UILabel",
                  simpleName: "UILabel",
                  origin: "uikit",
                  text: "简体中文",
                }),
              ],
            }),
            makeNode(11, {
              className: "UIImageView",
              simpleName: "UIImageView",
              origin: "uikit",
              testId: "checkmark",
              actions: [],
            }),
          ],
        }),
        makeNode(12, {
          className: "flutter.ProductCard",
          simpleName: "ProductCard",
          origin: "flutter",
          role: "group",
          flutter: { local: true },
          actions: ["click"],
          children: [
            makeNode(13, {
              className: "flutter.Text",
              simpleName: "Text",
              origin: "flutter",
              text: "键盘",
            }),
            makeNode(14, {
              className: "flutter.FilledButton",
              simpleName: "FilledButton",
              origin: "flutter",
              actions: ["click", "drag"],
              actionParams: { drag: { axis: "horizontal", minimumDistance: 24 } },
              children: [
                makeNode(15, {
                  className: "flutter.Text",
                  simpleName: "Text",
                  origin: "flutter",
                  text: "加入购物车",
                }),
              ],
            }),
            makeNode(16, {
              className: "flutter.Badge",
              simpleName: "Badge",
              origin: "flutter",
              value: "STOCK-99",
              state: { enabled: false },
              visibility: { kind: "hidden" },
            }),
            makeNode(17, {
              className: "flutter.Tag",
              simpleName: "Tag",
              origin: "flutter",
              label: "PromoBanner",
              visibility: { kind: "offscreen", direction: "below" },
            }),
            makeNode(18, {
              className: "flutter.Note",
              simpleName: "Note",
              origin: "flutter",
              text: "Covered",
              visibility: { kind: "blocked", byId: 14, byName: "FilledButton", inferred: false },
            }),
          ],
        }),
        makeNode(19, {
          className: "flutter.ProductCard",
          simpleName: "ProductCard",
          origin: "flutter",
          actions: ["click"],
          children: [
            makeNode(20, {
              className: "flutter.Text",
              simpleName: "Text",
              origin: "flutter",
              text: "鼠标",
            }),
            makeNode(21, {
              className: "flutter.FilledButton",
              simpleName: "FilledButton",
              origin: "flutter",
              actions: ["click"],
              children: [
                makeNode(22, {
                  className: "flutter.Text",
                  simpleName: "Text",
                  origin: "flutter",
                  text: "加入购物车",
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ];
}

it("queries a single frozen snapshot locally with find, closest, parent and children without extra RPCs", async () => {
  const roots = makeRichSampleRoots();
  const { paths, requests } = await listen((_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) {
      const { rootId } = req.params ?? {};
      if (rootId === 12) {
        const card = roots[0]?.children?.[2];
        if (!card) throw new Error("Missing card");
        return makeTreeResult([card], 2);
      }
      return makeTreeResult(roots, 1);
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  const script = `
    const s = await mobileuse.tree()
    const fullClass = s.find({ className: "org.wikipedia.WMFLanguageCell" }).map(n => n.ref)
    const shortClass = s.find({ className: "WMFLanguageCell" }).map(n => n.ref)
    const byText = s.find({ text: "简体" }).map(n => n.ref)
    const byExact = s.find({ text: "简体", exact: true }).map(n => n.ref)
    const byHint = s.find({ text: "malaysia" }).map(n => n.ref)
    const byLabel = s.find({ text: "promoBanner" }).map(n => n.ref)
    const byValue = s.find({ text: "stock-99" }).map(n => n.ref)
    const combined = s.find({ className: "UIImageView", testId: "checkmark" }).map(n => n.ref)
    const none = s.find({ testId: "missing" })
    const hiddenAndOffscreen = s.find(n => n.visibility !== undefined).map(n => [n.ref, n.visibility.kind])

    // Row scoping: 大马简体 has no checkmark, must not leak into 简体 row
    const malayTitle = s.find({ className: "UILabel", text: "大马简体", exact: true })[0]
    const malayRow = malayTitle.closest({ className: "WMFLanguageCell" })
    const malaySelfClosest = malayTitle.closest({ className: "UILabel" })
    const malayChecks = malayRow.find({ testId: "checkmark" })
    const malayLabels = malayRow.find({ className: "UILabel" }).map(n => n.text)
    const malayLongClick = malayRow.find(n => n.actions.includes("longClick")).map(n => n.ref)
    const malayMissingClosest = malayTitle.closest({ className: "ProductCard" })
    const malayFindExcludesSelf = malayRow.find({ className: "WMFLanguageCell" })

    const simpRow = s.find({ className: "UILabel", text: "简体", exact: true })[0]
      .closest({ className: "WMFLanguageCell" })
    const simpChecks = simpRow.find({ testId: "checkmark" }).map(n => n.ref)

    // Nested button & drag/click cards: match keyboard card only
    const keyboardCards = s.find({ className: "ProductCard" }).filter(card =>
      card.find({ text: "键盘", exact: true }).length > 0 &&
      card.find(n => n.text === "加入购物车").length > 0
    )
    const dragNodes = keyboardCards[0].find(n => n.actions.includes("drag")).map(n => ({
      ref: n.ref,
      axis: n.actionParams?.drag?.axis,
      parent: n.parent?.ref,
      childRefs: n.children.map(c => c.ref),
    }))
    const closestByPredicate = keyboardCards[0]
      .find({ text: "加入购物车", exact: true })[0]
      .closest(n => n.role === "group")?.ref ?? null

    // Subtree root boundary: closest must stop at local root @12 and never see @1
    const sub = await mobileuse.tree({ ref: "@12" })
    const subRoot = sub.tree[0]
    const subText = sub.find({ text: "键盘", exact: true })[0]
    const subCrossRoot = subText.closest({ className: "FrameLayout" })

    return {
      fullClass,
      shortClass,
      byText,
      byExact,
      byHint,
      byLabel,
      byValue,
      combined,
      none,
      hiddenAndOffscreen,
      malayRowRef: malayRow.ref,
      malaySelfClosestRef: malaySelfClosest.ref,
      malayChecks,
      malayLabels,
      malayLongClick,
      malayMissingClosest: malayMissingClosest ?? null,
      malayFindExcludesSelf,
      simpChecks,
      keyboardCardRefs: keyboardCards.map(c => c.ref),
      dragNodes,
      closestByPredicate,
      subRootParent: subRoot.parent ?? null,
      subCrossRoot: subCrossRoot ?? null,
    }
  `;

  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(requests.filter((r) => r.method === DaemonMethod.TREE_GET)).toHaveLength(2);
  expect(JSON.parse(result.stdout).data).toEqual({
    fullClass: ["@2", "@7"],
    shortClass: ["@2", "@7"],
    byText: ["@4", "@5", "@9", "@10"],
    byExact: ["@9"],
    byHint: ["@5"],
    byLabel: ["@17"],
    byValue: ["@16"],
    combined: ["@11"],
    none: [],
    hiddenAndOffscreen: [
      ["@16", "hidden"],
      ["@17", "offscreen"],
      ["@18", "blocked"],
    ],
    malayRowRef: "@2",
    malaySelfClosestRef: "@4",
    malayChecks: [],
    malayLabels: ["大马简体", "简体中文（马来西亚）"],
    malayLongClick: ["@6"],
    malayMissingClosest: null,
    malayFindExcludesSelf: [],
    simpChecks: ["@11"],
    keyboardCardRefs: ["@12"],
    dragNodes: [{ ref: "@14", axis: "horizontal", parent: "@12", childRefs: ["@15"] }],
    closestByPredicate: "@12",
    subRootParent: null,
    subCrossRoot: null,
  });
});

it("serializes full snapshot nested trees alongside flat node references in the same result", async () => {
  const roots = [
    makeNode(1, {
      simpleName: "RootBox",
      window: { displayId: 0, touchable: true },
      children: [
        makeNode(2, {
          className: "android.widget.LinearLayout",
          simpleName: "LinearLayout",
          bounds: { x: 24, y: 320, width: 640, height: 128 },
          ios: { sceneId: "s-1" },
          ext: { tag: "custom" },
          children: [
            makeNode(3, {
              simpleName: "TextView",
              text: "Hello",
              flutter: { local: true },
            }),
          ],
        }),
      ],
    }),
  ];
  const { paths } = await listen((_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) return makeTreeResult(roots, 1);
    if (req.method === DaemonMethod.FIND) {
      return {
        snapshotId: "snap_02",
        snapshotPath: "/tmp/mobileuse/snap_02.json",
        matches: [
          {
            ref: "@3",
            className: "TextView",
            text: "Hello",
            actions: [],
            parent: "@2",
          },
        ],
      };
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  const script = `
    const s = await mobileuse.tree()
    const root = s.find({ className: "RootBox" })[0]
    const node = s.find({ className: "LinearLayout" })[0]
    const matches = s.find({ className: "TextView" })
    const live = await mobileuse.find({ text: "Hello" })
    const frozen = [s.tree, root, node, matches[0]].every(value =>
      Object.isFrozen(value) && (!value.children || Object.isFrozen(value.children)))
    const sameNode = root.children[0] === node && matches[0].parent === node
    return { s, rawTree: s.tree, root, node, matches, live, frozen, sameNode }
  `;

  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  const data = JSON.parse(result.stdout).data;

  expect(data.frozen).toBe(true);
  expect(data.sameNode).toBe(true);
  // s and s.tree preserve original nested structure without injected ref/parent
  expect(data.s.tree).toEqual(roots);
  expect(data.rawTree).toEqual(roots);
  expect(data.s.tree[0]).not.toHaveProperty("ref");
  expect(data.s.tree[0]).not.toHaveProperty("parent");

  // Root node omits parent, keeps window and child refs
  expect(data.root).toEqual({
    id: 1,
    ref: "@1",
    className: "android.widget.RootBox",
    simpleName: "RootBox",
    bounds: { x: 0, y: 0, width: 100, height: 48 },
    state: { enabled: true },
    actions: [],
    origin: "view",
    window: { displayId: 0, touchable: true },
    children: ["@2"],
  });
  expect(data.root).not.toHaveProperty("parent");
  expect(data.root).not.toHaveProperty("text");

  // Interior node keeps all own fields, platform/ext metadata, parent ref and child refs
  expect(data.node).toEqual({
    id: 2,
    ref: "@2",
    className: "android.widget.LinearLayout",
    simpleName: "LinearLayout",
    bounds: { x: 24, y: 320, width: 640, height: 128 },
    state: { enabled: true },
    actions: [],
    origin: "view",
    ios: { sceneId: "s-1" },
    ext: { tag: "custom" },
    parent: "@1",
    children: ["@3"],
  });

  // Leaf node in matches keeps flutter metadata, parent ref and empty children array
  expect(data.matches).toEqual([
    {
      id: 3,
      ref: "@3",
      className: "android.widget.TextView",
      simpleName: "TextView",
      text: "Hello",
      bounds: { x: 0, y: 0, width: 100, height: 48 },
      state: { enabled: true },
      actions: [],
      origin: "view",
      flutter: { local: true },
      parent: "@2",
      children: [],
    },
  ]);

  // Live find keeps compact FindMatch contract
  expect(data.live.matches).toEqual([
    { ref: "@3", className: "TextView", text: "Hello", actions: [], parent: "@2" },
  ]);

  // Top-level return of single node, s.tree, and invalid local query checks on leaf nodes
  const singleNode = await runCli(
    ["run", 'const s = await mobileuse.tree(); return s.find({ className: "TextView" })[0]'],
    { paths, env: {} },
  );
  expect(singleNode.exitCode, singleNode.stdout).toBe(0);
  expect(JSON.parse(singleNode.stdout).data).toMatchObject({
    id: 3,
    ref: "@3",
    parent: "@2",
    children: [],
  });

  const topTree = await runCli(["run", "const s = await mobileuse.tree(); return s.tree"], {
    paths,
    env: {},
  });
  expect(topTree.exitCode, topTree.stdout).toBe(0);
  expect(JSON.parse(topTree.stdout).data).toEqual(roots);

  const invalidLocal = await runCli(
    [
      "run",
      `
        const s = await mobileuse.tree()
        const leaf = s.find({ className: "TextView" })[0]
        const codes = []
        for (const call of [
          () => s.find({}),
          () => leaf.find({}),
          () => leaf.find({ device: "emulator-5554", text: "Hello" }),
          () => leaf.closest(),
          () => leaf.closest({ text: "a" }, {}),
        ]) {
          try { call() } catch (error) { codes.push(error.code) }
        }
        let closestMessage = null
        try { leaf.closest(null) } catch (error) { closestMessage = error.message }
        return { codes, closestMessage }
      `,
    ],
    { paths, env: {} },
  );
  expect(invalidLocal.exitCode, invalidLocal.stdout).toBe(0);
  expect(JSON.parse(invalidLocal.stdout).data).toEqual({
    codes: Array(5).fill("INVALID_ARGS"),
    closestMessage: expect.stringContaining("closest"),
  });
});

it("handles deep nested trees without stack overflow and rejects async local predicates", async () => {
  let deep: RawNode = makeNode(2501, { simpleName: "Leaf", text: "bottom" });
  for (let i = 2500; i >= 1; i--) {
    deep = makeNode(i, { simpleName: i === 1 ? "Top" : "Wrap", children: [deep] });
  }
  const { paths } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : makeTreeResult([deep], 1),
  );

  const script = `
    const s = await mobileuse.tree()
    const [leaf] = s.find({ text: "bottom", exact: true })
    const top = leaf.closest({ className: "Top" })
    let asyncCalls = 0
    const errors = []
    for (const invoke of [
      () => s.find(async n => { asyncCalls++; throw new Error("must not run") }),
      () => leaf.find(async () => true),
      () => leaf.closest(async () => true),
      () => s.find(() => Promise.reject(new Error("late rejected thenable"))),
    ]) {
      try {
        invoke()
      } catch (error) {
        errors.push(error.code)
      }
    }
    await new Promise(r => setTimeout(r, 20))
    return { leafRef: leaf.ref, topRef: top.ref, asyncCalls, errors }
  `;

  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(JSON.parse(result.stdout).data).toEqual({
    leafRef: "@2501",
    topRef: "@1",
    asyncCalls: 0,
    errors: Array(4).fill("INVALID_ARGS"),
  });
});

it("waitFor supports immediate match, all four retry values, disappearance, and returns queryable nodes", async () => {
  let captures = 0;
  const { paths, requests } = await listen((_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) {
      captures++;
      const loading =
        captures < 6 ? [makeNode(99, { simpleName: "Spinner", testId: "loading" })] : [];
      return makeTreeResult(
        [
          makeNode(1, {
            simpleName: "Card",
            children: [makeNode(2, { simpleName: "Text", text: `round-${captures}` }), ...loading],
          }),
        ],
        captures,
      );
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  const script = `
    // 1. Immediate hit (capture #1)
    const immediate = await mobileuse.waitFor(s => s.find({ text: "round-1" }), { interval: "20ms" })

    // 2. Retries on undefined, null, false, [] then returns node on capture #6
    let step = 0
    const card = await mobileuse.waitFor(s => {
      step++
      if (step === 1) return undefined
      if (step === 2) return null
      if (step === 3) return false
      if (step === 4) return []
      return s.find({ className: "Card" })[0]
    }, { interval: "20ms" })

    // Returned node still supports local queries
    const innerText = card.find({ className: "Text" })[0].text

    // 3. Disappearance condition (capture #7, loading already gone)
    const gone = await mobileuse.waitFor(
      s => s.find({ testId: "loading" }).length === 0,
      { interval: "20ms" },
    )

    return {
      immediateRefs: immediate.map(n => n.ref),
      cardRef: card.ref,
      innerText,
      gone,
      step,
    }
  `;

  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(requests.filter((r) => r.method === DaemonMethod.TREE_GET)).toHaveLength(7);
  expect(JSON.parse(result.stdout).data).toEqual({
    immediateRefs: ["@2"],
    cardRef: "@1",
    innerText: "round-6",
    gone: true,
    step: 5,
  });
});

it("waitFor supports async callbacks with same-device eval without re-entry", async () => {
  let treeCount = 0;
  let evalCount = 0;
  const order: string[] = [];
  const { paths } = await listen(async (_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) {
      treeCount++;
      order.push(`tree:${treeCount}`);
      return makeTreeResult(
        [makeNode(10, { simpleName: "EditText", testId: "input_user", text: "draft" })],
        treeCount,
      );
    }
    if (req.method === DaemonMethod.EVAL) {
      evalCount++;
      order.push(`eval:${evalCount}`);
      await new Promise((r) => setTimeout(r, 30));
      return { thread: "main", target: "@10", value: evalCount >= 2 ? "alice" : "bob" };
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  const script = `
    let active = 0
    let maxActive = 0
    const field = await mobileuse.waitFor(async s => {
      active++
      if (active > maxActive) maxActive = active
      try {
        const fields = s.find({ testId: "input_user" })
        if (fields.length !== 1) return false
        const [target] = fields
        const res = await mobileuse.eval({ target: target.ref, code: "self.text" })
        return res.value === "alice" ? target : false
      } finally {
        active--
      }
    }, { interval: "20ms", timeout: "3s" })
    return { ref: field.ref, maxActive }
  `;

  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(JSON.parse(result.stdout).data).toEqual({ ref: "@10", maxActive: 1 });
  expect(order).toEqual(["tree:1", "eval:1", "tree:2", "eval:2"]);
});

it("waitFor propagates sync throw, async reject, remote receipts, and session disconnect immediately", async () => {
  let mode: "ok" | "disconnect" | "background" | "evalFail" = "ok";
  let captures = 0;
  const { paths } = await listen((rpc, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) {
      captures++;
      if (mode === "disconnect" && captures >= 2) {
        rpc.close();
        return new Promise<JsonValue>(() => {});
      }
      if (mode === "background") {
        throw new RpcProtocolError("APP_NOT_FOREGROUND", "App is in background", {
          appId: "com.example.demo",
        });
      }
      return makeTreeResult([makeNode(1, { simpleName: "View" })], captures);
    }
    if (req.method === DaemonMethod.EVAL) {
      if (mode === "evalFail") {
        throw new RpcProtocolError("EVAL_FAILED", "Eval threw", { execution: "failed" });
      }
      return { thread: "main", value: 1 };
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  // Sync throw
  const syncRes = await runCli(
    ["run", 'await mobileuse.waitFor(() => { throw new RangeError("sync boom") })'],
    { paths, env: {} },
  );
  expect(syncRes.exitCode).toBe(1);
  expect(JSON.parse(syncRes.stdout).error).toMatchObject({
    code: "INTERNAL",
    message: "sync boom",
    data: { name: "RangeError", commands: [{ command: "tree", status: "succeeded" }] },
  });
  expect(captures).toBe(1);

  // Async reject
  captures = 0;
  const asyncRes = await runCli(
    [
      "run",
      'await mobileuse.waitFor(async () => { await Promise.resolve(); throw new TypeError("async boom") })',
    ],
    { paths, env: {} },
  );
  expect(asyncRes.exitCode).toBe(1);
  expect(JSON.parse(asyncRes.stdout).error).toMatchObject({
    code: "INTERNAL",
    message: "async boom",
    data: { name: "TypeError", commands: [{ command: "tree", status: "succeeded" }] },
  });
  expect(captures).toBe(1);

  // Remote capture error with structured receipt
  captures = 0;
  mode = "background";
  const bgRes = await runCli(
    ["run", 'await mobileuse.waitFor(() => true, { interval: "10ms", timeout: "2s" })'],
    { paths, env: {} },
  );
  expect(bgRes.exitCode).not.toBe(0);
  expect(JSON.parse(bgRes.stdout).error).toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: {
      appId: "com.example.demo",
      commands: [
        {
          command: "tree",
          status: "failed",
          code: "APP_NOT_FOREGROUND",
          data: { appId: "com.example.demo" },
        },
      ],
    },
  });
  expect(captures).toBe(1);

  // Remote eval failure inside async waitFor callback preserves execution receipt
  captures = 0;
  mode = "evalFail";
  const evalFailRes = await runCli(
    [
      "run",
      'await mobileuse.waitFor(async () => { await mobileuse.eval({ code: "boom()" }); return true })',
    ],
    { paths, env: {} },
  );
  expect(evalFailRes.exitCode).not.toBe(0);
  expect(JSON.parse(evalFailRes.stdout).error).toMatchObject({
    code: "EVAL_FAILED",
    data: {
      execution: "failed",
      commands: [
        { command: "tree", status: "succeeded" },
        { command: "eval", status: "failed", code: "EVAL_FAILED", data: { execution: "failed" } },
      ],
    },
  });
  expect(captures).toBe(1);

  // Disconnect on 2nd poll
  captures = 0;
  mode = "disconnect";
  const discRes = await runCli(
    ["run", 'await mobileuse.waitFor(() => false, { interval: "10ms", timeout: "2s" })'],
    { paths, env: {} },
  );
  expect(discRes.exitCode).not.toBe(0);
  expect(JSON.parse(discRes.stdout).error).toMatchObject({
    code: "DISCONNECTED",
    data: {
      commands: [
        { command: "tree", status: "succeeded" },
        { command: "tree", status: "failed", code: "DISCONNECTED" },
      ],
    },
  });
  expect(captures).toBe(2);
});

it("waitFor stops on timeout (inheriting run --timeout or explicit) and does not issue late requests", async () => {
  let captures = 0;
  const { paths } = await listen((_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.LOCK_LIST) return { locks: [] };
    if (req.method === DaemonMethod.TREE_GET) {
      captures++;
      return makeTreeResult([makeNode(1, { simpleName: "View" })], captures);
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  // Inherit run --timeout
  const res = await runCli(
    [
      "run",
      "--timeout",
      "120ms",
      `
        let errCode = null
        try {
          await mobileuse.waitFor(() => false, { interval: "40ms" })
        } catch (error) {
          errCode = error.code
        }
        await new Promise(r => setTimeout(r, 120))
        return { errCode }
      `,
    ],
    { paths, env: {} },
  );
  expect(res.exitCode, res.stdout).toBe(0);
  expect(JSON.parse(res.stdout).data).toEqual({ errCode: "TIMEOUT" });
  const afterTimeout = captures;
  expect(afterTimeout).toBeGreaterThanOrEqual(1);
  expect(afterTimeout).toBeLessThanOrEqual(4);

  // Uncaught waitFor timeout preserves the script call site line and column
  const uncaughtTimeout = await runCli(
    [
      "run",
      'const ok = 1\nawait mobileuse.waitFor(() => false, { timeout: "70ms", interval: "30ms" })',
    ],
    { paths, env: {} },
  );
  expect(uncaughtTimeout.exitCode).toBe(7);
  expect(JSON.parse(uncaughtTimeout.stdout).error).toMatchObject({
    code: "TIMEOUT",
    data: {
      source: "<inline>",
      line: 2,
      column: expect.any(Number),
      stack: expect.stringContaining("<inline>:2:"),
    },
  });

  // Late async callback settling or rejecting after timeout must not override timeout or crash
  captures = 0;
  const lateRes = await runCli(
    [
      "run",
      `
        // Finish the handshake before testing a deadline inside the callback.
        await mobileuse.locks()
        const codes = []
        const settled = []
        for (const shouldThrow of [false, true]) {
          let timedOut = false
          try {
            await mobileuse.waitFor(async () => {
              await new Promise(r => setTimeout(r, 140))
              settled.push({ shouldThrow, timedOut })
              if (shouldThrow) throw new Error("late rejection")
              return true
            }, { timeout: "50ms", interval: "20ms" })
          } catch (error) {
            timedOut = error.code === "TIMEOUT"
            codes.push(error.code)
          }
        }
        await new Promise(r => setTimeout(r, 200))
        return { codes, settled }
      `,
    ],
    { paths, env: {} },
  );
  expect(lateRes.exitCode, lateRes.stdout).toBe(0);
  expect(JSON.parse(lateRes.stdout).data).toEqual({
    codes: ["TIMEOUT", "TIMEOUT"],
    settled: [
      { shouldThrow: false, timedOut: true },
      { shouldThrow: true, timedOut: true },
    ],
  });
  expect(captures).toBe(2);
});

it("waitFor includes an unfinished handshake in its deadline without sending a late tree request", async () => {
  const gate = Promise.withResolvers<typeof hello>();
  const { paths, requests } = await listen(() => gate.promise);
  const result = await runCli(["run", 'await mobileuse.waitFor(() => true, { timeout: "50ms" })'], {
    paths,
    env: {},
  }).finally(() => gate.resolve(hello));
  expect(result.exitCode, result.stdout).toBe(7);
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "TIMEOUT",
    message: "waitFor timed out after 50ms",
    data: { commands: [{ command: "tree", status: "failed", code: "TIMEOUT" }] },
  });
  expect(requests.map((request) => request.method)).toEqual([DaemonMethod.CLI_HELLO]);
});

it("waitFor cancels in-flight captures and stops immediately when AbortSignal aborts", async () => {
  let captures = 0;
  let cancelledInDaemon = false;
  const { paths } = await listen((_, req, signal) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    if (req.method === DaemonMethod.TREE_GET) {
      captures++;
      return new Promise<JsonValue>((resolve, reject) => {
        const timer = setTimeout(() => resolve(makeTreeResult([makeNode(1)], captures)), 2000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            cancelledInDaemon = true;
            reject(new RpcProtocolError("TIMEOUT", "aborted"));
          },
          { once: true },
        );
      });
    }
    throw new Error(`Unexpected RPC ${req.method}`);
  });

  // Pre-aborted signal makes zero requests
  const preAborted = await runCli(
    [
      "run",
      `
        const ac = new AbortController()
        ac.abort(new Error("already cancelled"))
        try {
          await mobileuse.waitFor(() => true, { signal: ac.signal })
          return "unexpected"
        } catch (error) {
          return error.message
        }
      `,
    ],
    { paths, env: {} },
  );
  expect(preAborted.exitCode, preAborted.stdout).toBe(0);
  expect(JSON.parse(preAborted.stdout).data).toBe("already cancelled");
  expect(captures).toBe(0);

  // Mid-flight cancellation sends RPC cancel to daemon
  const midFlight = await runCli(
    [
      "run",
      `
        const ac = new AbortController()
        setTimeout(() => ac.abort(new Error("user stop")), 50)
        try {
          await mobileuse.waitFor(() => true, { signal: ac.signal, timeout: "5s" })
          return "unexpected"
        } catch (error) {
          await new Promise(r => setTimeout(r, 80))
          return error.message
        }
      `,
    ],
    { paths, env: {} },
  );
  expect(midFlight.exitCode, midFlight.stdout).toBe(0);
  expect(JSON.parse(midFlight.stdout).data).toBe("user stop");
  expect(captures).toBe(1);
  expect(cancelledInDaemon).toBe(true);
});

it("keeps the exact abort reason between polls and during an async callback", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : makeTreeResult([makeNode(1)]),
  );
  const script = `
    const outcomes = []
    for (const asyncCallback of [false, true]) {
      const controller = new AbortController()
      const reason = { asyncCallback }
      try {
        await mobileuse.waitFor(() => {
          setTimeout(() => controller.abort(reason), 10)
          return asyncCallback ? new Promise(() => {}) : false
        }, { signal: controller.signal, interval: "5s", timeout: "2s" })
      } catch (error) {
        outcomes.push(error === reason)
      }
    }
    return outcomes
  `;
  const result = await runCli(["run", script], { paths, env: {} });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(JSON.parse(result.stdout).data).toEqual([true, true]);
  expect(requests.filter((r) => r.method === DaemonMethod.TREE_GET)).toHaveLength(2);
});

it("integrates with real daemon: local queries publish no files or refs, tap+waitFor updates baseline", async () => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-waitfor-daemon-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const paths = resolveMobileUsePaths(home);

  let count = 0;
  let tapCount = 0;
  let treeRequests = 0;
  const sdkConnections: RpcConnection[] = [];
  const sdkServer = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    sdkConnections.push(rpc);
    const helloParams: SessionHelloParams = {
      protocol: PROTOCOL_VERSION,
      sdk: { version: "0.1.0", platform: "android" },
      app: { id: "com.example.demo", name: "com.example.demo", version: "1.0.0", pid: 4242 },
      device: { osVersion: "15", model: "Pixel 8", simulatorUdid: null },
      screen,
      foreground: true,
      modules: [{ name: "ui", version: 1, methods: ["getTree", SdkModule.UI.LOCATE] }],
    };
    rpc.onRequest(({ method }) => {
      if (method === SdkMethod.UI_GET_TREE) {
        treeRequests++;
        return {
          screen,
          roots: [
            makeNode(1, {
              simpleName: "DecorView",
              bounds: { x: 0, y: 0, width: 1080, height: 2400 },
              window: { displayId: 0, touchable: true },
              children: [
                makeNode(2, {
                  simpleName: "TextView",
                  testId: "state-counter-current-value",
                  text: `Count: ${count}`,
                  bounds: { x: 100, y: 100, width: 300, height: 80 },
                }),
                makeNode(3, {
                  simpleName: "Button",
                  testId: "state-counter-increment",
                  text: "递增",
                  bounds: { x: 100, y: 240, width: 300, height: 100 },
                  actions: ["click"],
                }),
              ],
            }),
          ],
        };
      }
      if (method === SdkMethod.UI_LOCATE) {
        return {
          kind: "xml",
          resolution: "live",
          resource: "counter_layout",
        } satisfies UiLocateResult;
      }
      throw new RpcProtocolError("UNSUPPORTED", `Unsupported ${method}`);
    });
    rpc.sendEvent(SdkMethod.SESSION_HELLO, helloParams);
  });
  await new Promise<void>((resolve) => sdkServer.listen(0, "127.0.0.1", resolve));
  onTestFinished(async () => {
    for (const c of sdkConnections) c.close();
    await new Promise<void>((resolve) => sdkServer.close(() => resolve()));
  });
  const sdkPort = (sdkServer.address() as AddressInfo).port;

  const backend: DeviceDiscoveryBackend = {
    input: {
      platform: "android",
      quantize: (point) => point,
      async screen() {
        return { width: screen.width, height: screen.height, rotation: 0 };
      },
      async sendPointGesture(_device, _gesture, _screen, options) {
        await options.revalidate();
        tapCount++;
        if (tapCount === 1) {
          // Simulate async UI update arriving after tap's own observation
          setTimeout(() => {
            count = 1;
          }, 80);
        }
        return "adb";
      },
      async sendTracks() {
        return { via: "adb", actualDurationMs: 0 };
      },
    },
    watchDevices(onDevices) {
      queueMicrotask(() =>
        onDevices([
          {
            id: "emulator-5554",
            transportId: "1",
            platform: "android",
            model: "Pixel 8",
            osVersion: "15",
            state: "online",
          },
        ]),
      );
      return { close() {} };
    },
    async listAppSockets(deviceId) {
      return deviceId === "emulator-5554"
        ? [{ deviceId, socketName: "mobileuse_4242", pid: 4242 }]
        : [];
    },
    async openForward() {
      return { host: "127.0.0.1", port: sdkPort, close: async () => {} };
    },
    async drainForwards() {},
  };

  const daemon = new MobileUseDaemonServer({ paths, backend });
  await daemon.start();
  onTestFinished(() => daemon.stop());

  const script = `
    const before = await mobileuse.tree()
    const [inc] = before.find({ testId: "state-counter-increment" })
    const beforeCounter = before.find({ testId: "state-counter-current-value" })[0]

    // Local queries must not create new snapshot files
    const fs = await import("node:fs")
    const path = await import("node:path")
    const snapDir = path.dirname(before.snapshotPath)
    const filesAfterLocal = fs.readdirSync(snapDir).length

    const tapReceipt = await mobileuse.input.tap(inc.ref)
    const waited = await mobileuse.waitFor(
      async s => {
        const hit = s.find({ testId: "state-counter-current-value", text: "Count: 1", exact: true })[0]
        if (!hit) return false
        // Verify real daemon LockManager queue is released during async waitFor callback
        const located = await mobileuse.locate(hit.ref)
        return { hit, snapshotId: s.snapshotId, locatedKind: located.location.kind }
      },
      { interval: "25ms", timeout: "3s" },
    )

    // Subtree waitFor must NOT advance global diff baseline
    const subHit = await mobileuse.waitFor(
      s => s.find({ text: "Count: 1", exact: true })[0],
      { ref: waited.hit.ref, interval: "25ms", timeout: "3s" },
    )

    // After waitFor advanced baseline to "Count: 1", a subsequent tap with no further UI change compares against waited.snapshotId
    const secondTap = await mobileuse.input.tap(inc.ref)
    return {
      filesAfterLocal,
      beforeText: beforeCounter.text,
      beforeStillOriginal: before.find({ testId: "state-counter-current-value" })[0].text,
      updatedText: waited.hit.text,
      updatedRef: waited.hit.ref,
      locatedKind: waited.locatedKind,
      waitedSnapshotId: waited.snapshotId,
      subHitRef: subHit.ref,
      tapDelivery: tapReceipt.delivery,
      secondTapUi: secondTap.ui,
      snapshotPath: before.snapshotPath,
    }
  `;

  const appsRes = await runCli(["apps", "--device", "emulator-5554"], { paths, env: {} });
  expect(appsRes.exitCode, appsRes.stdout).toBe(0);

  const lockRes = await runCli(["lock", "--device", "emulator-5554"], { paths, env: {} });
  expect(lockRes.exitCode, lockRes.stdout).toBe(0);
  const { lockId } = JSON.parse(lockRes.stdout).data;

  const res = await runCli(["run", script, "--app", "com.example.demo", "--lock", lockId], {
    paths,
    env: {},
  });
  expect(res.exitCode, res.stdout).toBe(0);
  const data = JSON.parse(res.stdout).data;

  expect(data.filesAfterLocal).toBe(1);
  expect(data.beforeText).toBe("Count: 0");
  expect(data.beforeStillOriginal).toBe("Count: 0");
  expect(data.updatedText).toBe("Count: 1");
  expect(data.updatedRef).toBe("@2");
  expect(data.locatedKind).toBe("xml");
  expect(data.subHitRef).toBe("@2");
  expect(data.tapDelivery).toBe("sent");
  // Baseline was advanced by waitFor's global tree ("Count: 1") and preserved by subtree waitFor
  expect(data.secondTapUi).toMatchObject({
    kind: "diff",
    baseSnapshotId: data.waitedSnapshotId,
    added: {},
    changed: {},
    removed: [],
  });
  expect(tapCount).toBe(2);
  expect(treeRequests).toBeGreaterThanOrEqual(5);
  // Persisted snapshot file still has raw nested format
  const persisted = JSON.parse(readFileSync(data.snapshotPath, "utf8"));
  expect(persisted.tree[0].children[0].text).toBe("Count: 0");
  expect(readdirSync(dirname(data.snapshotPath)).length).toBeGreaterThanOrEqual(2);
});
