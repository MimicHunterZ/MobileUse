import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import {
  type AddressInfo,
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { duplexPair } from "node:stream";
import {
  checkSchema,
  DaemonMethod,
  type InputParams,
  type JsonValue,
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  type RawNode,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
  UiGetTreeParamsSchema,
  type UiGetTreeResult,
  UiLocateParamsSchema,
} from "@mimichunterz/mobileuse-protocol";
import {
  FrameTooLargeError,
  RpcConnection,
  RpcProtocolError,
  type RpcReplyOptions,
} from "@mimichunterz/mobileuse-rpc";
import { assertSnapshotIntegrity, checkSnapshotView } from "@mimichunterz/mobileuse-snapshot-test";
import { describe, expect, expectTypeOf, it, onTestFinished } from "vitest";
import { requestDaemon } from "../../test/request-daemon.ts";
import {
  type DeviceDiscoveryBackend,
  parseDeviceLines,
  TrackDevicesParser,
} from "../discovery/adb-backend.ts";
import type { DiscoveredDevice, DiscoveredSocket } from "../discovery/device.ts";
import { AdbInput, keyboardRegions, supportsMotionEvents } from "../input/adb-input.ts";
import type { InputScreen } from "../input/input-display.ts";
import { executeInput } from "../input/input-execution.ts";
import type { PreparedGesture } from "../input/input-gesture.ts";
import { InputRouter } from "../input/input-router.ts";
import { LiveResolver, targetGeometry } from "../input/live-resolver.ts";
import { selectTapPoint } from "../input/tap-point.ts";
import type { TargetResolver } from "../input/target-resolver.ts";
import { resolveMobileUsePaths } from "../paths.ts";
import { MobileUseDaemonServer } from "../server.ts";
import { Registry } from "../session/registry.ts";
import { serializeTreeJson } from "../tree/tree-service.ts";
import { findNodes } from "./find.ts";
import { type FrozenTree, RefSpace } from "./ref-space.ts";
import { SnapshotIndex, subtree } from "./snapshot-nodes.ts";
import { SnapshotStore } from "./snapshot-store.ts";

const screen = {
  width: 1080,
  height: 2400,
  unit: "px" as const,
  scale: 2.625,
  rotation: 0 as const,
};

function node(id: number, extra: Partial<RawNode> = {}): RawNode {
  return {
    id,
    className: `android.widget.${extra.simpleName ?? "View"}`,
    simpleName: "View",
    bounds: { x: 0, y: 0, width: 10, height: 10 },
    state: { enabled: true },
    actions: [],
    origin: "view",
    ...extra,
  };
}

/** Root (1) with children 2 and 3; 3 is blocked by local id 2. */
function sampleTree(): UiGetTreeResult {
  return {
    screen,
    roots: [
      node(1, {
        simpleName: "DecorView",
        children: [
          node(2, { simpleName: "Button", text: "OK", actions: ["click"] }),
          node(3, {
            simpleName: "TextView",
            text: "below",
            visibility: { kind: "blocked", byId: 2, byName: "Button", inferred: true },
          }),
        ],
      }),
    ],
  };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof RpcProtocolError) return err.code;
    throw err;
  }
  return undefined;
}

const owner = {};

function publish(space: RefSpace, tree: UiGetTreeResult) {
  const capture = space.freeze(owner, tree, []);
  capture.commit();
  return capture.raw;
}

function geometryFor(tree: FrozenTree, space: RefSpace) {
  const index = new SnapshotIndex(tree);
  return (ref: number) => targetGeometry(index.resolve(space.requireRef(owner, ref)));
}

function geometryForRaw(tree: UiGetTreeResult) {
  const space = new RefSpace();
  return geometryFor(publish(space, tree), space);
}

describe("RefSpace", () => {
  it("reuses live ids after reordering, temporary absence and repeated queries", () => {
    const space = new RefSpace();
    expect(codeOf(() => space.requireRef(owner, 1))).toBe("STALE_REF");
    const first = publish(space, sampleTree());
    expect(first.roots[0]?.id).toBe(1);
    expect(space.requireRef(owner, 3)).toBe(3);
    publish(space, { screen, roots: [node(1), node(30)] });
    expect(space.localId(owner, 4)).toBe(30);
    const second = publish(space, sampleTree());
    expect(second.roots[0]?.id).toBe(1);
    expect(second.roots[0]?.children?.[1]?.visibility).toEqual({
      kind: "blocked",
      byId: 2,
      byName: "Button",
      inferred: true,
    });
    expect(space.localId(owner, 3)).toBe(3);
    expect(codeOf(() => space.requireRef(owner, 7))).toBe("NOT_FOUND");
  });

  it("rejects only ambiguous tap bindings, preserving read-only publication", () => {
    const space = new RefSpace();
    publish(space, sampleTree());
    space.invalidate(owner);
    const tree = publish(space, {
      screen,
      roots: [
        node(1, { children: [node(2, { text: "alice" }), node(2, { text: "隐藏文案" }), node(3)] }),
        node(4, { children: [node(5)] }),
        node(6, {
          children: [
            node(7),
            node(9, { visibility: { kind: "blocked", byId: 2, byName: "duplicate" } }),
            node(10, { touch: { blockerIds: [4] } }),
            node(11, { touch: { blockerIds: [99] } }),
            node(12, { children: [node(13, { actions: ["click"] }), node(13)] }),
            node(14, {
              occlusion: {
                coverage: "full",
                tested: node(1).bounds,
                remaining: [],
                blockers: [
                  { byId: 2, byName: "duplicate", source: "windowHitTest", inferred: false },
                ],
              },
            }),
          ],
        }),
      ],
      pages: [4, 8].map((id) => ({ id, className: "Page", simpleName: "Page" })),
    });
    expect(findNodes(tree.roots, { text: "隐藏文案" })[0]?.ref).toBe("@5");
    expect(space.requireRef(owner, 5)).toBe(5);
    const geometry = geometryFor(tree, space);
    for (const ref of [5, 7, 8, 11, 12, 13, 15, 17]) {
      expect(codeOf(() => geometry(ref))).toBe("PROTOCOL_MISMATCH");
    }
    expect(geometry(6).shape.bounds).toEqual(node(3).bounds);
    expect(geometry(10).window).toEqual(node(6).bounds);
    expect(codeOf(() => geometry(18))).toBe("INVALID_ARGS");
  });

  it("resolves clipped pixel geometry and a blocker outside the subtree after renumbering", () => {
    const space = new RefSpace();
    publish(space, sampleTree());
    space.invalidate(owner);
    const tree = publish(space, {
      screen: { ...screen, unit: "pt", scale: 2 },
      roots: [
        node(1, {
          children: [
            node(2, {
              touch: { clip: { x: 1, y: 1, width: 8, height: 6 }, blockerIds: [3] },
              ext: { touch: { blockerIds: [999] }, geometry: "unavailable" },
            }),
            node(3, { bounds: { x: 0, y: 0, width: 8, height: 10 } }),
          ],
        }),
      ],
    });
    const geometry = geometryFor(tree, space);
    const target = geometry(5);
    expect(target.shape.clip).toEqual({ x: 2, y: 2, width: 16, height: 12 });
    expect(target.avoid.map((item) => item.bounds)).toEqual([
      { x: 0, y: 0, width: 16, height: 20 },
    ]);
    expect(selectTapPoint(target, tree.screen, new AdbInput("adb").quantize)).toEqual({
      x: 17,
      y: 8,
    });
  });

  it("selects from the same clipped pixel interval regardless of framework origin", () => {
    const bounds = { x: 0.1, y: 1.1, width: 3, height: 4 };
    const clip = { ...bounds, width: 0.3 };
    for (const origin of ["flutter", "swiftui", "custom"]) {
      const space = new RefSpace();
      const tree = publish(space, {
        screen: { ...screen, unit: "pt", scale: 3 },
        roots: [
          node(1, {
            origin,
            bounds,
            children: [
              node(2, { origin, bounds, touch: { clip } }),
              node(3, { origin, bounds, ios: { geometry: "shared" } }),
            ],
          }),
        ],
      });
      const geometry = geometryFor(tree, space);
      expect(codeOf(() => geometry(3))).toBe("UNSUPPORTED");
      expect(selectTapPoint(geometry(2), tree.screen, (point) => point)).toEqual({
        x: 1,
        y: 10,
      });
    }
  });

  it("defaults a root without window constraints and leaves other windows out of avoidance", () => {
    const geometry = geometryForRaw({
      screen,
      roots: [
        node(1, { children: [node(2, { touch: { blockerIds: [3] } })] }),
        node(3),
        node(4, {
          window: { displayId: 0, touchable: false },
          children: [node(5)],
        }),
        node(6, {
          window: { displayId: 1, touchable: true },
          children: [node(7)],
        }),
      ],
    });
    expect(geometry(2)).toMatchObject({ touchable: true, avoid: [] });
    expect(geometry(5).touchable).toBe(false);
    expect(codeOf(() => geometry(7))).toBe("UNSUPPORTED");
  });

  it("selects a point in either of two stacked windows with the same frame", () => {
    const frame = { x: 0, y: 0, width: 1080, height: 2400 };
    const geometry = geometryForRaw({
      screen,
      roots: [
        node(1, {
          bounds: frame,
          children: [
            node(2, {
              bounds: { x: 100, y: 200, width: 300, height: 100 },
              actions: ["click"],
              visibility: { kind: "blocked", byId: 4, byName: "View" },
            }),
          ],
        }),
        node(3, {
          bounds: frame,
          children: [
            node(4, { bounds: frame }),
            node(5, { bounds: { x: 0, y: 2000, width: 1080, height: 200 }, actions: ["click"] }),
          ],
        }),
      ],
    });
    const quantize = new AdbInput("adb").quantize;
    expect(selectTapPoint(geometry(2), screen, quantize)).toEqual({
      x: 250,
      y: 250,
    });
    expect(selectTapPoint(geometry(5), screen, quantize)).toEqual({
      x: 540,
      y: 2100,
    });
  });

  it("stops before sending if float rounding removes the only visible pixel", () => {
    const bounds = { x: 16777217, y: 0, width: 1, height: 10 };
    const display = { ...screen, width: 16777218 };
    const geometry = geometryForRaw({ screen: display, roots: [node(1, { bounds })] });
    expect(codeOf(() => selectTapPoint(geometry(1), display, new AdbInput("adb").quantize))).toBe(
      "UNSUPPORTED",
    );
  });

  it("preserves a hole in a transformed blocker and intersects an ancestor clipping path", () => {
    const clip = node(1).bounds;
    const ring = (l: number, t: number, r: number, b: number) => [
      { verb: "M" as const, coords: [l, t] },
      { verb: "L" as const, coords: [r, t] },
      { verb: "L" as const, coords: [r, b] },
      { verb: "L" as const, coords: [l, b] },
      { verb: "Z" as const, coords: [] },
    ];
    const geometry = geometryForRaw({
      screen,
      roots: [
        node(1, {
          children: [
            node(2, {
              touch: { clipsChildren: true },
              hitPath: { clip, evenOdd: false, elements: ring(1, 1, 4, 8) },
              children: [node(3, { touch: { blockerIds: [4] } })],
            }),
            node(4, {
              hitPath: {
                clip,
                evenOdd: true,
                elements: [...ring(0, 0, 10, 10), ...ring(3, 5, 8, 6)],
              },
            }),
          ],
        }),
      ],
    });
    expect(selectTapPoint(geometry(3), screen, new AdbInput("adb").quantize)).toEqual({
      x: 3,
      y: 5,
    });
  });

  it("clips a quadratic at both crossings and keeps a single exposed pixel", () => {
    const clip = { x: 0, y: 6, width: 10, height: 1 };
    const geometry = geometryForRaw({
      screen,
      roots: [
        node(1, {
          origin: "uikit",
          children: [
            node(2, {
              origin: "swiftui",
              ios: { geometry: "layout" },
              touch: { blockerIds: [3] },
              hitPath: {
                clip,
                evenOdd: false,
                elements: [
                  { verb: "M", coords: [0, 10] },
                  { verb: "Q", coords: [5, 0, 10, 10] },
                  { verb: "Z", coords: [] },
                ],
              },
            }),
            node(3, { origin: "uikit", bounds: { ...clip, width: 7 } }),
          ],
        }),
      ],
    });
    expect(selectTapPoint(geometry(2), screen, (point) => point)).toEqual({
      x: 7,
      y: 6,
    });
  });

  it("keeps the finite turning point of a nearly quadratic cubic", () => {
    const bounds = { x: 0, y: 0, width: 101, height: 102 };
    const geometry = geometryForRaw({
      screen,
      roots: [
        node(1, {
          origin: "swiftui",
          bounds,
          ios: { geometry: "layout" },
          hitPath: {
            clip: bounds,
            evenOdd: false,
            elements: [
              { verb: "M", coords: [0, 100.2] },
              { verb: "C", coords: [33, 2.7, 67, 2.7, 100, 100.2] },
              { verb: "Z", coords: [] },
            ],
          },
        }),
      ],
    });
    expect(selectTapPoint(geometry(1), screen, (point) => point)).toEqual({
      x: 50,
      y: 64,
    });
  });

  it.each([
    { start: 0, control: 0, end: 9, height: 3, y: 1, top: 0 },
    { start: 0, control: 0, end: 9, height: 3, y: 501, top: 500 },
    { start: 26, control: 1, end: 0, height: 6, y: 5, top: 0 },
    { start: 26, control: 1, end: 0, height: 6, y: 2005, top: 2000 },
  ])(
    "keeps the quadratic crossing at (1,$y) on the left edge only",
    ({ start, control, end, height, y, top }) => {
      function tap(side: number) {
        const bounds = { x: 0, y: top, width: 30, height };
        return selectTapPoint(
          {
            window: bounds,
            touchable: true,
            avoid: [],
            shape: {
              bounds,
              paths: [
                {
                  clip: { x: 1, y, width: 1, height: 1 },
                  evenOdd: false,
                  elements: [
                    { verb: "M", coords: [start, top] },
                    { verb: "Q", coords: [control, top + height / 2, end, top + height] },
                    { verb: "L", coords: [side, top + height] },
                    { verb: "L", coords: [side, top] },
                    { verb: "Z", coords: [] },
                  ],
                },
              ],
            },
          },
          screen,
          (point) => point,
        );
      }
      expect(tap(30)).toEqual({ x: 1, y });
      expect(codeOf(() => tap(0))).toBe("UNSUPPORTED");
    },
  );

  it.each([
    { roots: [node(1)], maxLocalId: Number.MAX_SAFE_INTEGER },
    { roots: [node(1), node(Number.MAX_SAFE_INTEGER + 1)] },
    { roots: [node(1, { touch: { blockerIds: [Number.MAX_SAFE_INTEGER] } })] },
    { roots: [node(1)], pages: [{ id: 2, className: "Page", simpleName: "Page", rootId: 0 }] },
  ])(
    "rejects invalid reference arithmetic without advancing or publishing a partial range %#",
    (raw) => {
      const refs = new RefSpace();
      publish(refs, sampleTree());
      expect(codeOf(() => publish(refs, { screen, ...raw }))).toBe("PROTOCOL_MISMATCH");
      expect(codeOf(() => refs.requireRef(owner, 4))).toBe("NOT_FOUND");
      expect(publish(refs, { screen, roots: [node(90)] }).roots[0]?.id).toBe(4);
    },
  );

  it("numbers sparse session ids without publishing unobserved ids", () => {
    const space = new RefSpace();
    expect(codeOf(() => publish(space, { screen, roots: [node(0x80000000)] }))).toBe(
      "PROTOCOL_MISMATCH",
    );
    publish(space, { screen, roots: [node(0x7fffffff)], maxLocalId: 0x7fffffff });
    expect(space.localId(owner, 1)).toBe(0x7fffffff);
    expect(codeOf(() => space.requireRef(owner, 9))).toBe("NOT_FOUND");
    expect(publish(space, { screen, roots: [node(1)] }).roots[0]?.id).toBe(2);
  });

  it("isolates concurrent connections and never reuses issued references", () => {
    const space = new RefSpace();
    publish(space, sampleTree());
    const other = {};
    expect(codeOf(() => space.requireRef(other, 1))).toBe("STALE_REF");
    const next = space.freeze(other, sampleTree(), []);
    expect(next.raw.roots[0]?.id).toBe(4);
    next.commit();
    expect(space.localId(owner, 1)).toBe(1);
    expect(space.localId(other, 4)).toBe(1);
    expect(codeOf(() => space.requireRef(other, 1))).toBe("STALE_REF");
    space.invalidate(owner);
    expect(codeOf(() => space.requireRef(owner, 1))).toBe("STALE_REF");
    expect(space.localId(other, 4)).toBe(1);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid snapshot id %s", (id) => {
    expect(() => assertSnapshotIntegrity({ tree: [node(id)] })).toThrow("Invalid id");
    expect(() =>
      assertSnapshotIntegrity({ tree: [], pages: [{ id, className: "Page", simpleName: "Page" }] }),
    ).toThrow("Invalid id");
  });

  it("checks nested nodes and pages in one id space and only resolves node targets", () => {
    const page = { id: 7, className: "Page", simpleName: "Page" };
    const tree = [node(1, { children: [node(5)] })];
    expect(() => assertSnapshotIntegrity({ tree: [...tree, node(5)] })).toThrow("Duplicate id @5");
    expect(() => assertSnapshotIntegrity({ tree, pages: [{ ...page, children: [page] }] })).toThrow(
      "Duplicate id @7",
    );
    expect(() => assertSnapshotIntegrity({ tree, pages: [{ ...page, id: 5 }] })).toThrow(
      "Duplicate id @5",
    );
    for (const target of [3, 7]) {
      expect(() => assertSnapshotIntegrity({ tree, pages: [{ ...page, rootId: target }] })).toThrow(
        "invalid rootId",
      );
      const blocked = node(9, { visibility: { kind: "blocked", byId: target, byName: "Overlay" } });
      expect(() => assertSnapshotIntegrity({ tree: [...tree, blocked], pages: [page] })).toThrow(
        "invalid visibility.byId",
      );
    }
  });

  it("preserves page and blocker targets across reference remapping with gaps", () => {
    const space = new RefSpace();
    publish(space, sampleTree());
    space.invalidate(owner);
    const blocker = {
      byId: 8,
      byName: "Overlay",
      source: "windowHitTest",
      inferred: false,
    } as const;
    const occlusion = {
      coverage: "partial" as const,
      tested: { x: 0, y: 0, width: 10, height: 10 },
      remaining: [{ x: 0, y: 0, width: 5, height: 10 }],
      blockers: [blocker, { ...blocker, byId: 6 }],
    };
    const roots = [
      node(1, {
        visibility: { kind: "blocked", byId: 8, byName: "Overlay" },
        occlusion,
        children: [node(6), node(8)],
      }),
    ];
    const pages = [{ id: 2, className: "Page", simpleName: "Page", rootId: 6 }];
    assertSnapshotIntegrity({ tree: roots, pages });
    const global = publish(space, { screen, roots, pages });
    expect.assert(global.pages);
    const refs = assertSnapshotIntegrity({ tree: global.roots, pages: global.pages });
    expect(refs.pages.get(7)?.rootId).toBe(6);
    expect(refs.nodes.get(4)?.visibility).toMatchObject({ byId: 5 });
    expect(refs.nodes.get(4)?.occlusion?.blockers.map((b) => b.byId)).toEqual([5, 6]);
    for (const ref of [...refs.nodes.keys(), ...refs.pages.keys()]) {
      expect(space.requireRef(owner, ref)).toBe(ref);
    }
    occlusion.blockers[1] = { ...blocker, byId: 2 };
    expect(() => assertSnapshotIntegrity({ tree: roots, pages })).toThrow(
      "invalid occlusion blocker @2",
    );
  });

  it("preserves valid action parameters during renumbering", () => {
    const space = new RefSpace();
    const valid = publish(space, {
      screen,
      roots: [
        node(1, {
          actionParams: {
            longClick: { minimumDurationMs: 500 },
            drag: { axis: "horizontal", minimumDistance: 0 },
            longPressDrag: { minimumDurationMs: 350, minimumDistance: 24 },
            swipe: { direction: "left" },
          },
        }),
      ],
    });
    expect(valid.roots[0]?.actionParams).toEqual({
      longClick: { minimumDurationMs: 500 },
      drag: { axis: "horizontal", minimumDistance: 0 },
      longPressDrag: { minimumDurationMs: 350, minimumDistance: 24 },
      swipe: { direction: "left" },
    });
  });
});

function treeQuery() {
  const reply: RpcReplyOptions = {};
  return { kind: "tree" as const, reply };
}

it("freezes deeply nested gestures in px and reports the SDK path on a failed refresh", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-gestures-"));
  const [client, server] = duplexPair();
  const connection = new RpcConnection(client);
  const sdk = new RpcConnection(server);
  onTestFinished(() => {
    connection.close();
    sdk.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const store = new SnapshotStore(dir);
  const signal = new AbortController().signal;
  const leaf = { kind: "drag", minimumDistance: 4 };
  let tree: unknown = leaf;
  for (let i = 0; i < 6000; i++) {
    tree = {
      kind: "sequence",
      children: [{ kind: "longPress", seconds: 1, maximumDistance: 5 }, tree],
    };
  }
  const extra = { nested: [true, null, { value: "kept" }] };
  const gesture = { priority: "default", tree };
  const ext = { extra, touch: { blockerIds: [123] }, gesture: { tree: "custom" } };
  sdk.onRequest(
    () =>
      ({
        screen: { ...screen, unit: "pt", scale: 3 },
        roots: [node(1, { children: [{ ...node(42), gesture, ext } as RawNode] })],
      }) as unknown as JsonValue,
  );
  const snapshot = await store.refresh(connection, signal, 10000, treeQuery());
  const saved = JSON.parse(readFileSync(snapshot.snapshotPath, "utf8"));
  expect(saved.screen.unit).toBe("px");
  const savedNode = saved.tree[0].children[0];
  expect(savedNode.ext).toEqual(ext);
  let current = savedNode.gesture.tree;
  expect(current.children[0]).toEqual({ kind: "longPress", seconds: 1, maximumDistance: 15 });
  for (let i = 0; i < 6000; i++) current = current.children[1];
  expect(current).toEqual({ kind: "drag", minimumDistance: 12 });
  const view = {
    ...serializeTreeJson(snapshot.snapshotId, snapshot.raw, { full: true }),
    snapshotPath: snapshot.snapshotPath,
  };
  checkSnapshotView(view, ["tree", "--full", "--format", "json"], saved);
  current.minimumDistance = 13;
  expect(() => checkSnapshotView(view, ["tree", "--full", "--format", "json"], saved)).toThrow();
  const files = readdirSync(dir);
  Object.assign(leaf, { minimumDistance: "bad" });
  await expect(store.refresh(connection, signal, 10000, treeQuery())).rejects.toMatchObject({
    code: "PROTOCOL_MISMATCH",
    message: `Invalid SDK node 42 gesture.tree${".children[1]".repeat(6000)}.minimumDistance: Expected number`,
  });
  expect(store.baseline(connection)).toBeUndefined();
  expect(readdirSync(dir)).toEqual(files);
});

describe("findNodes", () => {
  const space = new RefSpace();
  const tree = publish(space, {
    screen,
    roots: [
      node(1, {
        simpleName: "DecorView",
        children: [
          node(2, {
            simpleName: "ImageButton",
            label: "返回",
            testId: "back_btn",
            actions: ["click"],
          }),
          node(3, { simpleName: "EditText", hint: "Search", text: "", actions: ["setText"] }),
          node(4, {
            simpleName: "TextView",
            text: "Search results",
            state: { enabled: false },
            visibility: { kind: "offscreen", direction: "below" },
          }),
        ],
      }),
    ],
  });

  it("matches text across text/hint/label/value case-insensitively and reports fields", () => {
    expect(findNodes(tree.roots, { text: "search" }).map((m) => m.ref)).toEqual(["@3", "@4"]);
    expect(findNodes(tree.roots, { text: "返回" })).toEqual([
      {
        ref: "@2",
        className: "ImageButton",
        label: "返回",
        testId: "back_btn",
        actions: ["click"],
        parent: "@1",
      },
    ]);
    const offscreen = findNodes(tree.roots, { text: "results" })[0];
    expect(offscreen?.disabled).toBe(true);
    expect(offscreen?.visibility).toBe("offscreen(below)");
  });

  it("supports --exact, --class (simple or full name) and --id with AND semantics", () => {
    expect(findNodes(tree.roots, { text: "search", exact: true })).toEqual([]);
    expect(findNodes(tree.roots, { text: "Search", exact: true }).map((m) => m.ref)).toEqual([
      "@3",
    ]);
    expect(
      findNodes(tree.roots, { className: "android.widget.EditText" }).map((m) => m.ref),
    ).toEqual(["@3"]);
    expect(
      findNodes(tree.roots, { className: "TextView", text: "search" }).map((m) => m.ref),
    ).toEqual(["@4"]);
    expect(findNodes(tree.roots, { testId: "back_btn" }).map((m) => m.ref)).toEqual(["@2"]);
    expect(findNodes(tree.roots, { testId: "back" })).toEqual([]);
  });
});

it.each([
  [28, "swipe <x1> <y1> <x2> <y2> [duration(ms)]", false],
  [29, "event <DOWN|UP|MOVE> <x> <y>", true],
  [30, "motionevent <DOWN|UP|MOVE> <x> <y>", true],
  [31, "motionevent <DOWN|UP|MOVE|CANCEL> <x> <y>", true],
] as const)("detects separate touch events in the API %i input help", (_, usage, expected) => {
  expect(
    supportsMotionEvents(
      `The commands and default sources are:\n      ${usage} (Default: touchscreen)`,
    ),
  ).toBe(expected);
});

describe("Android touch windows", () => {
  it("preserves disjoint touch regions and ignores hidden and secondary windows", () => {
    const ime = `  Window #4 Window{54c19c4 u0 InputMethod}:
    mDisplayId=0 stackId=0
    mIsImWindow=true mIsWallpaper=false
    touchable region=SkRegion((0,1019,412,1894)(800,1019,1080,1894))
    mHasSurface=true
      Surface: shown=true`;
    const dump = [
      ime,
      ime.replace("shown=true", "shown=false"),
      ime.replace("mDisplayId=0", "mDisplayId=1"),
    ].join("\n");
    expect(keyboardRegions(dump)).toEqual([
      { x: 0, y: 1019, width: 412, height: 875 },
      { x: 800, y: 1019, width: 280, height: 875 },
    ]);
    expect(() => keyboardRegions(ime.replace("SkRegion", "Unknown"))).toThrow(/touch region/);
  });
});

describe("adb track-devices parsing", () => {
  it("requires a transport only on Android", () => {
    type Device = { id: string; state: "online"; model: string; osVersion: string };
    expectTypeOf<Device & { platform: "android" }>().not.toExtend<DiscoveredDevice>();
    expectTypeOf<
      Device & { platform: "ios"; transportId: string }
    >().not.toExtend<DiscoveredDevice>();
  });

  it("splits length-prefixed frames across chunk boundaries", () => {
    const payloads: string[] = [];
    const parser = new TrackDevicesParser((p) => payloads.push(p));
    const body = "emulator-5554\tdevice product:sdk model:Pixel_8 device:emu transport_id:1\n";
    const frame = `${Buffer.byteLength(body).toString(16).padStart(4, "0")}${body}`;
    parser.push(Buffer.from(frame.slice(0, 7)));
    parser.push(Buffer.from(`${frame.slice(7)}0000`));
    expect(payloads).toEqual([body, ""]);
    expect(parseDeviceLines(payloads[0] ?? "")).toEqual([
      {
        id: "emulator-5554",
        platform: "android",
        model: "Pixel 8",
        state: "online",
        transportId: "1",
      },
    ]);
    expect(parseDeviceLines("")).toEqual([]);
  });

  it("accepts only a valid terminal transport ID and preserves other devices", () => {
    const rows = [
      "missing device",
      "zero device transport_id:0",
      "negative device transport_id:-1",
      "malformed device transport_id:23x",
      "overflow device transport_id:18446744073709551616",
      "notLast device transport_id:8 model:Foo",
      "good device transport_id:3 transport_id:18446744073709551615",
    ];
    expect(parseDeviceLines(rows.join("\n"))).toStrictEqual([
      {
        id: "good",
        platform: "android",
        model: "good",
        state: "online",
        transportId: "18446744073709551615",
      },
    ]);
  });

  it("maps device states", () => {
    expect(
      parseDeviceLines("a\tunauthorized transport_id:8\nb\toffline transport_id:9\n").map(
        (d) => d.state,
      ),
    ).toEqual(["unauthorized", "offline"]);
  });
});

function makeHello(appId: string, pid: number): SessionHelloParams {
  return {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.0", platform: "android" },
    app: { id: appId, name: appId, version: "1.0.0", pid },
    device: { osVersion: "15", model: "Pixel 8", simulatorUdid: null },
    screen,
    foreground: true,
    modules: [{ name: "ui", version: 1, methods: ["getTree", SdkModule.UI.LOCATE] }],
  };
}

async function startFakeSdk(
  appId: string,
  pid: number,
): Promise<{
  port: number;
  server: Server;
  readonly captures: number;
  readonly queries: JsonValue[];
  readonly firstObservation: Promise<void>;
  show(tree: UiGetTreeResult | RpcProtocolError): void;
  backgroundOn(method: string): void;
  close(): Promise<void>;
}> {
  const connections: RpcConnection[] = [];
  const queries: JsonValue[] = [];
  const firstObservation = Promise.withResolvers<void>();
  let visible: UiGetTreeResult | RpcProtocolError | undefined;
  let captures = 0;
  let backgroundOn: string | undefined;
  const server: Server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    connections.push(rpc);
    rpc.onRequest(async (req) => {
      if (req.method === backgroundOn)
        rpc.sendEvent(SdkMethod.SESSION_FOREGROUND, { foreground: false });
      if (req.method === SdkMethod.UI_LOCATE) {
        if (!checkSchema(UiLocateParamsSchema, req.params) || req.params.localId !== 2)
          throw new RpcProtocolError("STALE_REF", "Unexpected session id");
        return { kind: "xml", resolution: "live", resource: "test:layout/demo" };
      }
      if (req.method === SdkMethod.UI_GET_TREE) {
        captures++;
        const params = req.params ?? {};
        if (!checkSchema(UiGetTreeParamsSchema, params))
          throw new RpcProtocolError("INVALID_ARGS", "Unexpected tree parameters");
        queries.push(params.targetIds ?? params.afterInput ?? null);
        if (params.afterInput) firstObservation.resolve();
        if (visible instanceof RpcProtocolError) throw visible;
        if (visible) return visible as unknown as JsonValue;
        return {
          screen,
          roots: [
            node(1, {
              simpleName: "DecorView",
              children: [node(2, { simpleName: "TextView", text: appId })],
            }),
          ],
        } as unknown as JsonValue;
      }
      throw new RpcProtocolError("UNSUPPORTED", `Unsupported ${req.method}`);
    });
    rpc.sendEvent(SdkMethod.SESSION_HELLO, makeHello(appId, pid));
  });

  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });

  return {
    port,
    server,
    backgroundOn(method) {
      backgroundOn = method;
    },
    queries,
    firstObservation: firstObservation.promise,
    show(tree) {
      visible = tree;
    },
    get captures() {
      return captures;
    },
    async close() {
      for (const c of connections.splice(0)) c.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

describe("Registry.unregisterApp and MobileUseDaemonServer multi-app discovery", () => {
  it("keeps live bindings after failed refresh and releases only disconnected sessions", async ({
    onTestFinished,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "mobileuse-snapshots-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const registry = new Registry(dir);
    const signal = new AbortController().signal;
    function connect(maxFrameBytes: number) {
      const [client, server] = duplexPair();
      const connection = new RpcConnection(client, { maxFrameBytes });
      const sdk = new RpcConnection(server);
      const ids: string[] = [];
      sdk.onRequest(({ id }) => {
        ids.push(id);
        return sampleTree() as unknown as JsonValue;
      });
      onTestFinished(() => {
        connection.close();
        sdk.close();
      });
      return { connection, sdk, ids };
    }
    const { connection: conn1, sdk: sdk1, ids } = connect(4096);
    const app1 = {
      socketKey: "emu:mobileuse_1001",
      deviceId: "emu",
      appId: "com.example.a",
      pid: 1001,
      foreground: true,
      hello: makeHello("com.example.a", 1001),
      connection: conn1,
    };
    registry.registerApp(app1);

    const store = registry.snapshotStore(app1);
    const lateCapture = store.refresh(conn1, signal, 10000, treeQuery());
    const initial = treeQuery();
    const latest = store.refresh(conn1, signal, 10000, initial);
    await expect(lateCapture).rejects.toMatchObject({ code: "STALE_REF" });
    const first = await latest;
    expect(ids).toHaveLength(2);
    expect(first.snapshotPath.endsWith(`-${ids[1]}.json`)).toBe(true);
    const resolver: TargetResolver = new LiveResolver(registry);
    initial.reply.onFinish?.(true);
    const binding = await resolver.resolve(app1, { ref: 2 }, signal, 10000);
    expect(binding.screen).toEqual(screen);
    expect(store.requireRef(conn1, 2)).toBe(2);
    expect(binding.start?.shape.bounds).toEqual(node(2).bounds);
    await expect(resolver.resolve(app1, { ref: 4 }, signal, 10000)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      resolver.resolve(app1, { ref: 2 }, AbortSignal.abort(), 10000),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(store.requireRef(conn1, 2)).toBe(2);
    await expect(
      store.refresh(conn1, AbortSignal.abort(), 10000, treeQuery()),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
    const { connection: tiny } = connect(1);
    await expect(store.refresh(tiny, signal, 10000, treeQuery())).rejects.toBeInstanceOf(
      FrameTooLargeError,
    );
    expect(store.baseline(conn1)).toBe(first);
    expect(store.requireRef(conn1, 2)).toBe(2);

    sdk1.onRequest(() => {
      throw new RpcProtocolError("APP_NOT_FOREGROUND", "App left foreground during capture");
    });
    const failed = store.refresh(conn1, signal, 10000, treeQuery());
    expect(store.requireRef(conn1, 2)).toBe(2);
    await expect(failed).rejects.toMatchObject({ code: "APP_NOT_FOREGROUND" });
    expect(store.baseline(conn1)).toBe(first);

    sdk1.onRequest(() => ({ screen, roots: [node(1)] }) as unknown as JsonValue);
    const cancelled = new AbortController();
    const aborted = store.refresh(conn1, cancelled.signal, 10000, treeQuery());
    cancelled.abort();
    const older = treeQuery();
    const replacement = store.refresh(conn1, signal, 10000, older);
    await expect(aborted).rejects.toMatchObject({ name: "RpcCancelledError" });
    await replacement;
    const newer = treeQuery();
    const current = await store.refresh(conn1, signal, 10000, newer);
    expect(current.raw.roots[0]?.id).toBe(1);
    newer.reply.onFinish?.(true);
    older.reply.onFinish?.(true);
    expect(store.baseline(conn1)).toBe(current);
    expect(store.requireRef(conn1, 2)).toBe(2);
    await expect(resolver.resolve(app1, { ref: 2 }, signal, 10000)).rejects.toMatchObject({
      code: "NOT_HITTABLE",
    });
    const replaced = await resolver.resolve(app1, { ref: 1 }, signal, 10000);
    expect(replaced.start?.shape.bounds).toEqual(node(1).bounds);
    registry.unregisterApp(app1.socketKey);
    expect(conn1.isClosed).toBe(true);
    expect(store.baseline(conn1)).toBeUndefined();
    expect(codeOf(() => store.requireRef(conn1, 1))).toBe("STALE_REF");

    const { connection: conn2, sdk: sdk2 } = connect(4096);
    const app2 = {
      socketKey: "emu:mobileuse_1002",
      deviceId: "emu",
      appId: "com.example.a",
      pid: 1002,
      foreground: true,
      hello: makeHello("com.example.a", 1002),
      connection: conn2,
    };
    registry.registerApp(app2);
    const next = registry.snapshotStore(app2);
    sdk2.onRequest(
      () =>
        ({
          ...sampleTree(),
          pages: [{ id: 4, className: "Page", simpleName: "Page", rootId: 3 }],
        }) as unknown as JsonValue,
    );
    const reconnectedTree = treeQuery();
    const second = await next.refresh(conn2, signal, 10000, reconnectedTree);
    reconnectedTree.reply.onFinish?.(true);
    expect(dirname(second.snapshotPath)).toBe(dirname(first.snapshotPath));
    expect(second.raw.roots[0]?.id).toBe(4);
    await expect(resolver.resolve(app1, { ref: 5 }, signal, 10000)).rejects.toMatchObject({
      code: "STALE_REF",
    });
    await expect(resolver.resolve(app2, { ref: 3 }, signal, 10000)).rejects.toMatchObject({
      code: "STALE_REF",
    });
    const page = subtree(second.raw, next.requireRef(conn2, 7));
    expect(page.roots.map((root) => root.id)).toEqual([6]);
    await expect(resolver.resolve(app2, { ref: 7 }, signal, 10000)).rejects.toMatchObject({
      code: "INVALID_ARGS",
    });
    const child = await resolver.resolve(app2, { ref: 6 }, signal, 10000);
    expect(child.start?.avoid.map((shape) => shape.bounds)).toEqual([node(2).bounds]);
    const reconnected = await resolver.resolve(app2, { ref: 4 }, signal, 10000);
    expect(reconnected.start?.shape.bounds).toEqual(node(1).bounds);
    expect(codeOf(() => next.requireRef(conn2, 1))).toBe("STALE_REF");
    next.invalidate(conn1);
    expect(next.baseline(conn2)).toBe(second);
    expect(next.requireRef(conn2, 4)).toBe(4);
    sdk2.onRequest(() => ({ ...sampleTree(), truncated: true }) as unknown as JsonValue);
    await expect(next.refresh(conn2, signal, 10000, treeQuery())).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    expect(next.requireRef(conn2, 4)).toBe(4);

    const late = next.refresh(conn2, signal, 10000, treeQuery());
    registry.unregisterApp(app2.socketKey);
    await expect(late).rejects.toMatchObject({ code: "DISCONNECTED" });
    expect(next.baseline(conn2)).toBeUndefined();
  });

  async function startDiscovery(...extraDevices: string[]) {
    const tmpHome = mkdtempSync(join(tmpdir(), "mobileuse-multi-app-"));
    const sdkA = await startFakeSdk("com.example.a", 1001);
    const sdkB = await startFakeSdk("com.example.b", 1002);
    const portsBySocket = new Map<string, number>([
      ["mobileuse_1001", sdkA.port],
      ["mobileuse_1002", sdkB.port],
    ]);

    const devices = ["emulator-5554", ...extraDevices];
    const activeSockets: DiscoveredSocket[] = devices.map((deviceId) => ({
      deviceId,
      socketName: "mobileuse_1001",
      pid: 1001,
    }));
    let listSocketCalls = 0;

    const backend: DeviceDiscoveryBackend = {
      input: new AdbInput(join(tmpHome, "adb")),
      watchDevices(onDevices) {
        queueMicrotask(() =>
          onDevices(
            devices.map((id, index) => ({
              id,
              transportId: String(index + 1),
              platform: "android",
              model: "Pixel 8",
              osVersion: "15",
              state: "online",
            })),
          ),
        );
        return { close() {} };
      },
      async listAppSockets(deviceId) {
        listSocketCalls += 1;
        return activeSockets.filter((socket) => socket.deviceId === deviceId);
      },
      async openForward(_deviceId, socketName) {
        const port = portsBySocket.get(socketName);
        if (!port) throw new Error(`Unknown socket ${socketName}`);
        return { host: "127.0.0.1", port, async close() {} };
      },
      async drainForwards() {},
    };

    const paths = resolveMobileUsePaths(tmpHome);
    const daemon = new MobileUseDaemonServer({ paths, backend });
    await daemon.start();

    const cliSocket = await new Promise<ReturnType<typeof createConnection>>((resolve, reject) => {
      const s = createConnection(paths.socketPath);
      s.once("connect", () => resolve(s));
      s.once("error", reject);
    });
    const cli = new RpcConnection(cliSocket);

    onTestFinished(async () => {
      cli.close();
      await daemon.stop();
      await sdkA.close();
      await sdkB.close();
      rmSync(tmpHome, { recursive: true, force: true });
    });
    return { daemon, cli, cliSocket, sdkA, sdkB, activeSockets, scans: () => listSocketCalls };
  }

  it("rejects missing and ambiguous page roots before publishing any new bindings", async () => {
    const { cli, sdkA } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const page = { id: 2, className: "Page", simpleName: "Page" };
    const tree = (rootId?: number) =>
      cli.request(DaemonMethod.TREE_GET, { lock, format: "json", ...(rootId && { rootId }) });
    sdkA.show({ screen, roots: [node(1)], pages: [{ ...page, rootId: 1 }] });
    await expect(tree()).resolves.toMatchObject({ snapshotId: "snap_01", pages: [{ id: 2 }] });
    sdkA.show({
      screen,
      roots: [node(10)],
      pages: [{ ...page, children: [{ ...page, id: 20, rootId: 10 }] }],
    });
    await expect(tree(2)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(tree(3)).rejects.toMatchObject({ code: "NOT_FOUND" });
    sdkA.show({ screen, roots: [node(1), node(1)], pages: [{ ...page, rootId: 1 }] });
    await expect(tree(2)).rejects.toMatchObject({ code: "AMBIGUOUS" });
    sdkA.show({
      screen,
      roots: [node(1)],
      pages: [
        { ...page, rootId: 1 },
        { ...page, id: 1 },
      ],
    });
    await expect(tree(2)).rejects.toMatchObject({ code: "AMBIGUOUS" });
    sdkA.show({ screen, roots: [node(90)], pages: [{ ...page, rootId: 90 }] });
    await expect(tree(2)).resolves.toMatchObject({ snapshotId: "snap_02", tree: [{ id: 3 }] });
  });

  it("isolates the same app across devices without interpreting device ids as paths", async () => {
    const others = ["Emulator-5554", "192.0.2.1:5555", "../emulator-5554"];
    const { cli, daemon } = await startDiscovery(...others);
    const dirs = new Set<string>();
    for (const device of ["emulator-5554", ...others]) {
      const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {
        device,
      });
      const { snapshotPath } = await requestDaemon(cli, DaemonMethod.FIND, {
        lock,
        text: "com.example.a",
      });
      const dir = dirname(snapshotPath);
      expect(dirname(dirname(dir))).toBe(daemon.paths.artifactsDir);
      dirs.add(dir.toLowerCase());
    }
    expect(dirs.size).toBe(1 + others.length);
  });

  it("retains the last 20 snapshots per app across sequential queries on one device", async () => {
    const { cli, activeSockets, daemon } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const deviceId = "emulator-5554";
    activeSockets.push({ deviceId, socketName: "mobileuse_1002", pid: 1002 });
    const find = (app: string) => requestDaemon(cli, DaemonMethod.FIND, { lock, app, text: app });
    const a = "com.example.a";
    const b = "com.example.b";
    const first = await find(a);
    const legacy = join(
      daemon.paths.artifactsDir,
      "tree-1000000000000-00000000-0000-4000-8000-000000000000.json",
    );
    writeFileSync(legacy, "{}");
    const oldest = await find(b);
    await expect.poll(() => Date.now()).toBeGreaterThan(Date.now());
    const retained = [];
    for (let i = 0; i < 20; i++) retained.push((await find(b)).snapshotPath);
    await expect.poll(() => existsSync(oldest.snapshotPath)).toBe(false);
    expect(existsSync(first.snapshotPath)).toBe(true);
    expect(existsSync(legacy)).toBe(true);
    expect(dirname(first.snapshotPath)).toBe(join(daemon.paths.artifactsDir, deviceId, a));
    expect(dirname(oldest.snapshotPath)).toBe(join(daemon.paths.artifactsDir, deviceId, b));
    for (let i = 0; i < 20; i++) await find(a);
    await expect.poll(() => existsSync(first.snapshotPath)).toBe(false);
    expect(retained.every((path) => existsSync(path))).toBe(true);
  });

  it.each(["tree", "tree @ref", "find"])(
    "protects %s files until RPC write completion",
    async (command) => {
      const { cli, cliSocket, sdkA, daemon } = await startDiscovery();
      const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const other = new RpcConnection(createConnection(daemon.paths.socketPath));
      onTestFinished(() => other.close());
      await cli.request(DaemonMethod.FIND, { lock, className: "DecorView" });
      sdkA.show({ screen, roots: [node(1, { text: "x".repeat(2 * 1024 * 1024) })] });
      cliSocket.pause();
      const pending = requestDaemon(
        cli,
        command === "find" ? DaemonMethod.FIND : DaemonMethod.TREE_GET,
        command === "find"
          ? { lock, className: "View" }
          : { lock, format: "json", full: true, ...(command === "tree @ref" && { rootId: 1 }) },
      );
      await expect.poll(() => sdkA.captures).toBe(2);
      const app = daemon.registry.resolveApp("emulator-5554");
      const store = daemon.registry.snapshotStore(app);
      sdkA.show(sampleTree());
      const find = () => requestDaemon(other, DaemonMethod.FIND, { lock, text: "OK" });
      const local = await find();
      await expect.poll(() => Date.now()).toBeGreaterThan(Date.now());
      for (let i = 0; i < 20; i++) await find();
      await expect.poll(() => existsSync(local.snapshotPath)).toBe(false);
      expect(store.baseline(app.connection)).toBeUndefined();
      cliSocket.resume();
      const view = await pending;
      expect(JSON.parse(readFileSync(view.snapshotPath, "utf8")).snapshotId).toBe(view.snapshotId);
      if (command === "tree") {
        expect(store.baseline(app.connection)?.snapshotId).toBe(view.snapshotId);
        await find();
        expect(existsSync(view.snapshotPath)).toBe(true);
      } else {
        expect(store.baseline(app.connection)).toBeUndefined();
        await find();
        await expect.poll(() => existsSync(view.snapshotPath)).toBe(false);
      }
    },
  );

  it.each(["cancel", "disconnect", "oversize"])(
    "releases a failed reply's file and retains the previous baseline on %s",
    async (failure) => {
      const { cli, cliSocket, sdkA, daemon } = await startDiscovery();
      const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const first = await requestDaemon(cli, DaemonMethod.TREE_GET, { lock });
      const dir = dirname(first.snapshotPath);
      const other = new RpcConnection(createConnection(daemon.paths.socketPath));
      onTestFinished(() => other.close());
      const find = () => other.request(DaemonMethod.FIND, { lock, text: "OK" });
      if (failure === "oversize") {
        // Escaping once for compact text and again for RPC exceeds the outgoing frame only.
        sdkA.show({ screen, roots: [node(1, { text: "\\".repeat(MAX_FRAME_BYTES / 4) })] });
        await expect(cli.request(DaemonMethod.TREE_GET, { lock })).rejects.toMatchObject({
          code: "INTERNAL",
          message: expect.stringContaining("exceeds limit"),
        });
      } else {
        sdkA.show({ screen, roots: [node(1, { text: "x".repeat(2 * 1024 * 1024) })] });
        const controller = new AbortController();
        cliSocket.pause();
        const pending = cli.request(
          DaemonMethod.FIND,
          { lock, className: "View" },
          { signal: controller.signal },
        );
        await expect.poll(() => sdkA.captures).toBe(2);
        sdkA.show(sampleTree());
        await find();
        if (failure === "cancel") {
          controller.abort();
          await expect(pending).rejects.toMatchObject({ name: "RpcCancelledError" });
        } else {
          cli.close();
          await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
        }
      }
      sdkA.show(sampleTree());
      for (let i = 0; i < 21; i++) await find();
      await expect.poll(() => readdirSync(dir).length).toBe(21);
      expect(existsSync(first.snapshotPath)).toBe(true);
      const app = daemon.registry.resolveApp("emulator-5554");
      expect(daemon.registry.snapshotStore(app).baseline(app.connection)?.snapshotPath).toBe(
        first.snapshotPath,
      );
    },
  );

  it.each(["locate", "tap", "tree"])(
    "rejects %s with STALE_REF when the SDK disconnects during target lookup",
    async (command) => {
      const { cli, sdkA } = await startDiscovery();
      const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      let socket!: Socket;
      sdkA.server.once("connection", (connection) => {
        socket = connection;
      });
      await cli.request(DaemonMethod.TREE_GET, { lock });
      socket.cork();
      const pending =
        command === "locate"
          ? cli.request(DaemonMethod.LOCATE, { lock, ref: 2 })
          : command === "tree"
            ? cli.request(DaemonMethod.TREE_GET, { lock, rootId: 2 })
            : cli.request(DaemonMethod.INPUT, {
                lock,
                action: "tap",
                target: { ref: 2 },
                deadlineMs: Date.now() + 10000,
              });
      const rejected = expect(pending).rejects.toMatchObject({
        code: "STALE_REF",
        ...(command === "tap" && { data: { delivery: "not_sent" } }),
      });
      await expect.poll(() => socket.writableLength).toBeGreaterThan(0);
      socket.destroy();
      await rejected;
    },
  );

  it("returns LOCK_REQUIRED when unlocked during the SDK locate request", async () => {
    const { cli, sdkA } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    let socket!: Socket;
    sdkA.server.once("connection", (connection) => {
      socket = connection;
    });
    await cli.request(DaemonMethod.TREE_GET, { lock });
    socket.cork();
    const pending = cli.request(DaemonMethod.LOCATE, { lock, ref: 2 });
    await expect.poll(() => socket.writableLength).toBeGreaterThan(0);
    const cancelled = expect(pending).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
    await cli.request(DaemonMethod.LOCK_RELEASE, { lock });
    socket.uncork();
    await cancelled;
  });

  it("locates the same session target after refresh", async () => {
    const { cli, sdkA } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const locate = (ref: number) => cli.request(DaemonMethod.LOCATE, { lock, ref });
    await expect(locate(2)).rejects.toMatchObject({ code: "STALE_REF" });
    expect(sdkA.captures).toBe(0);
    await cli.request(DaemonMethod.TREE_GET, { lock });
    await cli.request(DaemonMethod.TREE_GET, { lock });
    await expect(locate(2)).resolves.toEqual({
      ref: "@2",
      location: { kind: "xml", resolution: "live", resource: "test:layout/demo" },
    });
    expect(sdkA.captures).toBe(2);
  });

  it("rejects a locate reply when the app leaves the foreground during lookup", async () => {
    const { cli, sdkA } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    await cli.request(DaemonMethod.TREE_GET, { lock });
    sdkA.backgroundOn(SdkMethod.UI_LOCATE);
    await expect(cli.request(DaemonMethod.LOCATE, { lock, ref: 2 })).rejects.toMatchObject({
      code: "APP_NOT_FOREGROUND",
    });
  });

  it("keeps the last binding and baseline if the app backgrounds during capture", async () => {
    const { cli, sdkA, daemon } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const first = await requestDaemon(cli, DaemonMethod.TREE_GET, { lock });
    const app = daemon.registry.resolveApp("emulator-5554");
    const store = daemon.registry.snapshotStore(app);
    sdkA.show({ screen, roots: [node(10)] });
    sdkA.backgroundOn(SdkMethod.UI_GET_TREE);
    await expect(cli.request(DaemonMethod.TREE_GET, { lock })).rejects.toMatchObject({
      code: "APP_NOT_FOREGROUND",
    });
    expect(store.baseline(app.connection)?.snapshotId).toBe(first.snapshotId);
    expect(store.requireRef(app.connection, 2)).toBe(2);
    expect(codeOf(() => store.requireRef(app.connection, 3))).toBe("NOT_FOUND");
  });

  const keyboard = { x: 0, y: 1600, width: 1080, height: 760 };
  const bar = { x: 0, y: 2360, width: 1080, height: 40 };
  const outside = { code: "INVALID_ARGS", message: /Path outside 1080x2400 display/ };
  const moved = { code: "INVALID_ARGS", message: /Display changed/ };
  type DisplayCase = [
    "px" | "@2",
    number,
    number,
    Partial<InputScreen>,
    typeof outside | undefined,
  ];
  it.each([
    ["@2", -1e-50, 0.5, {}, outside],
    ["@2", 0.5, -1e-50, {}, outside],
    ["px", 1080, 1, {}, outside],
    ["px", 1, 2400, {}, outside],
    ["px", 1079.999999, 1, {}, outside],
    ["px", 1, 2399.999999, {}, outside],
    ["px", 1, 1, { width: 1081 }, moved],
    ["px", 1, 1, { height: 2401 }, moved],
    ["px", 1, 1, { rotation: 180 }, moved],
    [
      "@2",
      0.5,
      0.5,
      { imeRegions: [{ ...keyboard, y: 1599 }] },
      { code: "UNSUPPORTED", message: /Keyboard moved/ },
    ],
    [
      "@2",
      0.5,
      0.5,
      { systemRegions: [{ ...bar, y: 2359 }] },
      { code: "UNSUPPORTED", message: /System bars moved/ },
    ],
    ["@2", 0.5, 0.5, {}, undefined],
    ["px", 99.5, 199.5, {}, undefined],
  ] satisfies DisplayCase[])(
    "checks %s gesture endpoint (%s, %s) and display changes %j before submission",
    async (target, x, y, change, error) => {
      const { cli, daemon, sdkA } = await startDiscovery();
      const { lockId: lock, deviceId } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const bound = target === "@2";
      if (bound) await cli.request(DaemonMethod.TREE_GET, { lock });
      const { registry, appLink, locks } = daemon;
      const app = bound ? registry.resolveApp(deviceId) : undefined;
      const router = new InputRouter(registry, appLink, new LiveResolver(registry));
      const params: InputParams = {
        lock,
        deadlineMs: Date.now() + 5000,
        action: "gesture",
        ...(bound && { target: { ref: 2 } }),
        tracks: [
          [
            [0, 0, 0],
            [80, x, y],
          ],
        ],
      };
      const initial = bound ? { ...screen, imeRegions: [keyboard], systemRegions: [bar] } : screen;
      const observations = [initial, { ...structuredClone(initial), ...change }];
      const submissions: PreparedGesture[] = [];
      const result = executeInput(
        locks,
        params,
        5000,
        new AbortController().signal,
        async (context) => {
          const plan = await router.route(params, context).plan({
            quantize: new AdbInput("adb").quantize,
            async screen(owner, readRegions, action) {
              expect(owner).toBe(app);
              expect(readRegions).toBe(bound);
              expect(action).toBe(observations.length === 2 ? undefined : "gesture");
              const next = observations.shift();
              expect.assert(next);
              return next;
            },
          });
          const { gesture, checkBeforeSend } = plan;
          expect.assert(gesture);
          expect(plan.refs).toEqual(bound ? { target } : {});
          return {
            checkBeforeSend,
            async send({ onSubmit }) {
              onSubmit();
              submissions.push(gesture);
            },
          };
        },
      );
      if (error) {
        await expect(result).rejects.toMatchObject({
          code: error.code,
          message: expect.stringMatching(error.message),
          data: { delivery: "not_sent" },
        });
        expect(submissions).toEqual([]);
      } else {
        await result;
        const end = bound ? [5, 5] : [99.5, 199.5];
        expect(submissions).toMatchObject([
          {
            action: "gesture",
            frames: [{ segments: [[0, 0, 0, 80, ...end]] }, { up: [0] }],
          },
        ]);
      }
      expect(sdkA.queries).toEqual(bound ? [null, [2]] : []);
      expect(observations).toHaveLength(error === outside ? 1 : 0);
    },
  );

  async function startAdbInput({ secondTapPid = 1001, motionEvents = false } = {}) {
    const { cli, daemon, sdkA } = await startDiscovery();
    const home = daemon.paths.homeDir;
    const submissionsFile = join(home, "submissions");
    writeFileSync(submissionsFile, "");
    writeFileSync(
      join(home, "adb"),
      `#!/bin/sh
dir=\${0%/*}
pause_at() {
  [ -f "$dir/$1" ] || return 0
  : > "$dir/waiting"
  while [ -f "$dir/$1" ]; do sleep 0.01; done
}
focus_window() {
  printf 'mCurrentFocus=Window{abc u0 com.example.a/.MainActivity}\\nWindow #0 Window{abc u0 com.example.a/.MainActivity}:\\n  mDisplayId=0\\n  mSession=Session{abc %s:u0a123}\\n  mOwnerUid=10123 package=com.example.a\\n' "$1"
}
for command do :; done
case "$command" in
  "dumpsys window") focus_window 1001;;
  *"dumpsys display"*)
    if [ -f "$dir/first-read" ]; then pause_at verify; else : > "$dir/first-read"; fi
    echo "DisplayViewport{valid=true, displayId=0, orientation=0, logicalFrame=Rect(0, 0 - 1080, 2400)}"
    case "$command" in *"dumpsys window"*) focus_window 1001;; esac
    case "$command" in *"input help"*) if ${motionEvents}; then echo '  event <DOWN|UP|MOVE> <x> <y>'; fi;; esac;;
  *)
    printf '%s %s\\n' "$1" "$2" >> "$dir/transports"
    printf '%s\\0' "$command" >> "$dir/submissions"
    case "$command" in
      "input swipe "*) pause_at swipe;;
      "input keyevent "*) pause_at key;;
      *"echo ready"*)
        echo 'tap 1'
        case "$command" in *"dumpsys window |"*) focus_window ${secondTapPid} | sed 's/^/focus /';; esac
        echo ready
        if read -r reply && [ "$reply" = continue ]; then
          printf 'tap 2\\nsent\\n'
        else
          echo interrupted
        fi;;
    esac;;
esac
`,
      { mode: 0o700 },
    );
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    const submittedCommands = () =>
      readFileSync(submissionsFile, "utf8").split("\0").filter(Boolean);
    function pauseAt(stage: "swipe" | "verify" | "key") {
      const file = join(home, stage);
      writeFileSync(file, "");
      const ready = new Promise<void>((resolve) => {
        const watcher = watch(home, () => {
          if (existsSync(join(home, "waiting"))) resolve();
        });
        onTestFinished(() => watcher.close());
      });
      return {
        entered: (request: Promise<JsonValue>) => Promise.race([ready, request]),
        resume: () => rmSync(file),
      };
    }
    return { cli, lock, submittedCommands, sdk: sdkA, daemon, pauseAt };
  }

  it.skipIf(process.platform === "win32")(
    "rejects a device-only app selector without submitting a tap to the sole app",
    async () => {
      const { cli, lock, submittedCommands } = await startAdbInput();
      const tap = cli.request(DaemonMethod.INPUT, {
        lock,
        app: "emulator-5554/",
        action: "tap",
        target: { x: 21, y: 32 },
        deadlineMs: Date.now() + 10000,
      });
      await expect(tap).rejects.toMatchObject({
        code: "NOT_FOUND",
        data: { delivery: "not_sent" },
      });
      expect(submittedCommands()).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "drops invalid and disconnected transports, blocks a stale plan and recovers on the new transport",
    async () => {
      const { cli, daemon, lock, submittedCommands, pauseAt } = await startAdbInput();
      const parser = new TrackDevicesParser((payload) =>
        daemon.registry.updateDevices(
          parseDeviceLines(payload).map((device) => ({ ...device, osVersion: "15" })),
        ),
      );
      const publish = (body: string) =>
        parser.push(Buffer.from(Buffer.byteLength(body).toString(16).padStart(4, "0") + body));
      const tap = () =>
        cli.request(DaemonMethod.INPUT, {
          lock,
          action: "tap",
          target: { x: 12, y: 34 },
          deadlineMs: Date.now() + 10000,
        });
      const disconnected = { code: "DISCONNECTED", data: { delivery: "not_sent" } };
      publish("emulator-5554 device transport_id:oops\nother device transport_id:2\n");
      expect(daemon.registry.listDevices().map((d) => d.id)).toEqual(["other"]);
      await expect(tap()).rejects.toMatchObject(disconnected);
      publish("emulator-5554 device transport_id:7\n");
      parser.push(Buffer.from("01zz"));
      await expect(tap()).rejects.toMatchObject(disconnected);
      publish("emulator-5554 device transport_id:7\n");
      const gate = pauseAt("verify");
      const pending = tap();
      await gate.entered(pending);
      publish("");
      expect(daemon.registry.listDevices()).toEqual([]);
      publish("emulator-5554 device transport_id:8\n");
      gate.resume();
      await expect(pending).rejects.toMatchObject(disconnected);
      expect(submittedCommands()).toEqual([]);
      await expect(tap()).resolves.toMatchObject({ delivery: "sent" });
      expect(submittedCommands()).toEqual(["input tap 12 34"]);
      expect(readFileSync(join(daemon.paths.homeDir, "transports"), "utf8")).toBe("-t 8\n");
    },
  );

  it.skipIf(process.platform === "win32").each(["swipe", "key"] as const)(
    "handles SDK disconnection after submitting a bound %s",
    async (action) => {
      const { cli, daemon, lock, submittedCommands, pauseAt } = await startAdbInput();
      const gate = pauseAt(action);
      const pending = cli.request(DaemonMethod.INPUT, {
        lock,
        app: "com.example.a",
        action,
        deadlineMs: Date.now() + 10000,
        ...(action === "key"
          ? { key: "HOME" }
          : {
              target: { x: 20, y: 80 },
              end: { x: 20, y: 10 },
              durationMs: 300,
            }),
      });
      await gate.entered(pending);
      daemon.registry.resolveApp("emulator-5554").connection.close();
      gate.resume();
      if (action === "key") {
        await expect(pending).resolves.toMatchObject({ key: "HOME", delivery: "sent" });
      } else {
        await expect(pending).rejects.toMatchObject({
          code: "DISCONNECTED",
          data: { delivery: "unknown" },
        });
      }
      expect(submittedCommands()).toHaveLength(1);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the device queue occupied until a submitted swipe finishes after unlock",
    async () => {
      const { cli, lock, submittedCommands, pauseAt } = await startAdbInput();
      const gate = pauseAt("swipe");
      const deadlineMs = Date.now() + 10000;
      const swipe = cli.request(DaemonMethod.INPUT, {
        lock,
        action: "swipe",
        target: { x: 20, y: 80 },
        end: { x: 20, y: 10 },
        durationMs: 1000,
        deadlineMs,
      });
      await gate.entered(swipe);
      await cli.request(DaemonMethod.LOCK_RELEASE, { lock });
      const next = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const tap = cli.request(DaemonMethod.INPUT, {
        lock: next.lockId,
        action: "tap",
        target: { x: 50, y: 50 },
        deadlineMs,
      });
      await expect(swipe).rejects.toMatchObject({
        code: "LOCK_REQUIRED",
        data: { delivery: "unknown", release: "unknown" },
      });
      expect(submittedCommands()).toEqual(["input swipe 20 80 20 10 1000"]);
      gate.resume();
      await expect(tap).resolves.toMatchObject({ delivery: "sent", point: { x: 50, y: 50 } });
      expect(submittedCommands()).toEqual(["input swipe 20 80 20 10 1000", "input tap 50 50"]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "queries the SDK per reference gesture and skips it for an unbound coordinate swipe",
    async () => {
      const { cli, lock, sdk, submittedCommands } = await startAdbInput();
      sdk.show({ screen, roots: [node(7, { bounds: { x: 20, y: 40, width: 40, height: 40 } })] });
      await cli.request(DaemonMethod.TREE_GET, { lock });
      const params = { lock, deadlineMs: Date.now() + 10000 };
      const target = { ref: 1 };
      const gestures: Record<string, JsonValue>[] = [
        { action: "tap" },
        { action: "longpress", durationMs: 650 },
      ];
      for (const gesture of gestures) {
        const result = await cli.request(DaemonMethod.INPUT, { ...params, ...gesture, target });
        expect(result).toMatchObject({
          delivery: "sent",
          point: { x: 40, y: 60 },
          target: "@1",
          ui: { kind: "diff" },
        });
      }
      const point = { x: 18, y: 73 };
      const end = { x: 19, y: 21 };
      const swipe = await cli.request(DaemonMethod.INPUT, {
        ...params,
        action: "swipe",
        target: point,
        end,
        durationMs: 300,
      });
      expect(swipe).toEqual({
        deviceId: "emulator-5554",
        via: "adb",
        delivery: "sent",
        point,
        end,
      });
      expect(sdk.queries).toEqual([null, [7], true, [7], true]);
      expect(submittedCommands()).toEqual([
        "input tap 40 60",
        "input swipe 40 60 40 60 650",
        "input swipe 18 73 19 21 300",
      ]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not send a reference swipe if the SDK disconnects during the final screen read",
    async () => {
      const { cli, lock, sdk, daemon, submittedCommands, pauseAt } = await startAdbInput();
      sdk.show({ screen, roots: [node(7, { bounds: { x: 20, y: 40, width: 40, height: 40 } })] });
      await cli.request(DaemonMethod.TREE_GET, { lock });
      const app = daemon.registry.resolveApp("emulator-5554");
      const gate = pauseAt("verify");
      const pending = cli.request(DaemonMethod.INPUT, {
        lock,
        action: "swipe",
        target: { ref: 1 },
        direction: "up",
        durationMs: 300,
        deadlineMs: Date.now() + 10000,
      });
      await gate.entered(pending);
      await sdk.close();
      await expect.poll(() => app.connection.isClosed).toBe(true);
      gate.resume();
      await expect(pending).rejects.toMatchObject({
        code: "STALE_REF",
        data: { delivery: "not_sent" },
      });
      expect(sdk.queries).toEqual([null, [7]]);
      expect(submittedCommands()).toEqual([]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the last baseline and never resends a tap when saving the observation fails",
    async () => {
      const { cli, lock, submittedCommands } = await startAdbInput();
      const first = await requestDaemon(cli, DaemonMethod.TREE_GET, { lock });
      const original = readFileSync(first.snapshotPath);
      const tap = () =>
        requestDaemon(cli, DaemonMethod.INPUT, {
          lock,
          app: "com.example.a",
          action: "tap",
          format: "json",
          target: { x: 21, y: 32 },
          deadlineMs: Date.now() + 10000,
        });
      // A regular file blocks mkdir even on hosts where chmod cannot prevent writes.
      const directory = dirname(first.snapshotPath);
      const saved = `${directory}.saved`;
      renameSync(directory, saved);
      try {
        writeFileSync(directory, "blocked");
        await expect(tap()).resolves.toMatchObject({
          delivery: "sent",
          ui: { kind: "unavailable", code: "INTERNAL" },
        });
        expect(submittedCommands()).toEqual(["input tap 21 32"]);
      } finally {
        unlinkSync(directory);
        renameSync(saved, directory);
      }
      expect(readFileSync(first.snapshotPath)).toEqual(original);
      await expect(tap()).resolves.toMatchObject({
        delivery: "sent",
        ui: { kind: "diff", baseSnapshotId: first.snapshotId },
      });
      expect(submittedCommands()).toEqual(["input tap 21 32", "input tap 21 32"]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "queries live geometry once, keeps local reads out of diffs and never resends after observation failure",
    async () => {
      const { cli, lock, submittedCommands, sdk } = await startAdbInput();
      const show = (x: number, id: number, text: string) =>
        sdk.show({
          screen,
          roots: [
            node(90, {
              bounds: { x: 0, y: 0, width: 1080, height: 2400 },
              children: [
                node(id, { text, bounds: { x, y: 80, width: 40, height: 20 }, actions: ["click"] }),
              ],
            }),
          ],
        });
      const find = () => cli.request(DaemonMethod.FIND, { lock, className: "View", text: "save" });
      const tap = () =>
        cli.request(DaemonMethod.INPUT, {
          lock,
          action: "tap",
          format: "json",
          target: { ref: 2 },
          deadlineMs: Date.now() + 10000,
        });
      show(10, 81, "save");
      await expect(find()).resolves.toMatchObject({ matches: [{ ref: "@2" }] });
      show(60, 81, "save");
      await expect(tap()).resolves.toMatchObject({
        point: { x: 80, y: 90 },
        target: "@2",
        delivery: "sent",
        ui: { kind: "full", snapshotId: "snap_02", text: expect.stringContaining("save") },
      });
      expect(sdk.queries).toEqual([null, [81], true]);
      const view = await cli.request(DaemonMethod.TREE_GET, { lock });
      expect(view).toMatchObject({ snapshotId: "snap_03" });
      show(90, 81, "save again");
      await expect(cli.request(DaemonMethod.TREE_GET, { lock, rootId: 2 })).resolves.toMatchObject({
        text: expect.stringContaining("save again"),
      });
      await expect(find()).resolves.toMatchObject({ matches: [{ ref: "@2", text: "save again" }] });
      await expect(tap()).resolves.toMatchObject({
        point: { x: 110, y: 90 },
        ui: {
          kind: "diff",
          baseSnapshotId: "snap_03",
          snapshotId: "snap_06",
          added: {},
          removed: [],
          changed: { "@2": { text: "save again", bounds: { x: 90 } } },
        },
      });
      sdk.show({ ...sampleTree(), truncated: true });
      const coordinate = () =>
        cli.request(DaemonMethod.INPUT, {
          lock,
          app: "com.example.a",
          action: "tap",
          format: "json",
          target: { x: 21, y: 32 },
          deadlineMs: Date.now() + 10000,
        });
      await expect(coordinate()).resolves.toMatchObject({
        delivery: "sent",
        ui: { kind: "unavailable", code: "TIMEOUT" },
      });
      show(90, 82, "save again");
      await expect(tap()).rejects.toMatchObject({
        code: "NOT_HITTABLE",
        data: { delivery: "not_sent" },
      });
      await expect(coordinate()).resolves.toMatchObject({
        delivery: "sent",
        ui: {
          kind: "diff",
          baseSnapshotId: "snap_06",
          removed: ["@2"],
          added: { "@3": { parent: "@1", text: "save again" } },
        },
      });
      expect(submittedCommands()).toEqual([
        "input tap 80 90",
        "input tap 110 90",
        "input tap 21 32",
        "input tap 21 32",
      ]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "cancels an observation on unlock without losing the sent receipt or the last baseline",
    async () => {
      const { cli, lock, sdk, submittedCommands } = await startAdbInput();
      let socket!: Socket;
      sdk.server.once("connection", (connection) => {
        socket = connection;
      });
      const first = await requestDaemon(cli, DaemonMethod.TREE_GET, { lock });
      const tap = (lock: string) =>
        cli.request(DaemonMethod.INPUT, {
          lock,
          app: "com.example.a",
          action: "tap",
          target: { x: 21, y: 32 },
          deadlineMs: Date.now() + 10000,
        });
      socket.cork();
      const pending = tap(lock);
      try {
        // Keep the reply blocked until unlock, but surface a failed tap immediately.
        await Promise.race([sdk.firstObservation, pending]);
        expect(sdk.queries).toEqual([null, true]);
        await cli.request(DaemonMethod.LOCK_RELEASE, { lock });
      } finally {
        socket.uncork();
      }
      await expect(pending).resolves.toMatchObject({
        delivery: "sent",
        ui: { kind: "unavailable", code: "LOCK_REQUIRED" },
      });
      const next = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      await expect(tap(next.lockId)).resolves.toMatchObject({
        delivery: "sent",
        ui: { kind: "diff", baseSnapshotId: first.snapshotId },
      });
      expect(submittedCommands()).toEqual(["input tap 21 32", "input tap 21 32"]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the sent receipt if the SDK diagnostic exceeds the outgoing frame",
    async () => {
      const { cli, lock, sdk, submittedCommands } = await startAdbInput();
      sdk.show(new RpcProtocolError("TIMEOUT", "x".repeat(MAX_FRAME_BYTES - 132)));
      const result = await cli.request(DaemonMethod.INPUT, {
        lock,
        app: "com.example.a",
        action: "tap",
        target: { x: 21, y: 32 },
        deadlineMs: Date.now() + 10000,
      });
      expect(result).toMatchObject({
        delivery: "sent",
        ui: { kind: "unavailable", code: "INTERNAL", message: expect.stringContaining("frame") },
      });
      expect(submittedCommands()).toEqual(["input tap 21 32"]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not publish new refs or advance the baseline when the observation cannot be compared",
    async () => {
      const { cli, lock, sdk, submittedCommands } = await startAdbInput();
      sdk.show({ screen, roots: [node(1)] });
      await cli.request(DaemonMethod.TREE_GET, { lock });
      const tap = () =>
        cli.request(DaemonMethod.INPUT, {
          lock,
          app: "com.example.a",
          action: "tap",
          target: { x: 21, y: 32 },
          deadlineMs: Date.now() + 10000,
        });
      sdk.show({ screen, roots: [node(1), node(5), node(5)] });
      await expect(tap()).resolves.toMatchObject({
        delivery: "sent",
        ui: { kind: "unavailable", code: "AMBIGUOUS" },
      });
      await expect(cli.request(DaemonMethod.TREE_GET, { lock, rootId: 2 })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      sdk.show({ screen, roots: [node(1), node(8, { text: "next" })] });
      await expect(tap()).resolves.toMatchObject({
        delivery: "sent",
        ui: {
          kind: "diff",
          baseSnapshotId: "snap_01",
          snapshotId: "snap_02",
          text: expect.stringContaining('diff:\n  + View @2 "next"'),
        },
      });
      expect(submittedCommands()).toEqual(["input tap 21 32", "input tap 21 32"]);
    },
  );

  it("resolves both drag endpoints from a single SDK response", async () => {
    const { cli, daemon, sdkA } = await startDiscovery();
    sdkA.show({ screen, roots: [node(80), node(21)] });
    const { lockId } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    await cli.request(DaemonMethod.TREE_GET, { lock: lockId });
    const app = daemon.registry.resolveApp("emulator-5554");
    const bounds = { x: 22, y: 90, width: 40, height: 44 };
    sdkA.show({ screen, roots: [node(21, { bounds }), node(80)] });
    const targets = await new LiveResolver(daemon.registry).resolve(
      app,
      { ref: 1, endRef: 2 },
      new AbortController().signal,
      5000,
    );
    expect(targets.start?.shape.bounds).toEqual(node(80).bounds);
    expect(targets.end?.shape.bounds).toEqual(bounds);
    expect(sdkA.queries).toEqual([null, [80, 21]]);
  });

  it.skipIf(process.platform === "win32")(
    "submits a doubletap through one adb session with the requested interval",
    async () => {
      const { cli, lock, submittedCommands } = await startAdbInput();
      const target = { x: 12, y: 34 };
      const result = await cli.request(DaemonMethod.INPUT, {
        lock,
        action: "doubletap",
        target,
        intervalMs: 125,
        deadlineMs: Date.now() + 10_000,
      });
      expect(result).toEqual({
        deviceId: "emulator-5554",
        via: "adb",
        delivery: "sent",
        point: target,
      });
      const submissions = submittedCommands();
      expect(submissions).toHaveLength(1);
      expect(submissions[0]?.match(/input tap 12 34/g)).toHaveLength(2);
      expect(submissions[0]).toContain("read -t 0.125");
    },
  );

  it.skipIf(process.platform === "win32").each([1001, 2002])(
    "rechecks the bound Android app before the second tap (focused PID %i)",
    async (secondTapPid) => {
      const { cli, lock, submittedCommands } = await startAdbInput({ secondTapPid });
      const target = { x: 12, y: 34 };
      const result = cli.request(DaemonMethod.INPUT, {
        lock,
        app: "com.example.a",
        action: "doubletap",
        target,
        intervalMs: 125,
        deadlineMs: Date.now() + 10_000,
      });
      if (secondTapPid === 1001) {
        await expect(result).resolves.toMatchObject({
          via: "adb",
          delivery: "sent",
          point: target,
        });
      } else {
        await expect(result).rejects.toMatchObject({
          code: "APP_NOT_FOREGROUND",
          data: { delivery: "unknown", release: "confirmed", completedTaps: 1 },
        });
      }
      const commands = submittedCommands();
      expect(commands).toHaveLength(1);
      expect(commands[0]).toContain("dumpsys window |");
    },
  );

  it.skipIf(process.platform === "win32").each([true, false])(
    "selects the Android longpress command based on probed motion event support (%s)",
    async (motionEvents) => {
      const { cli, lock, submittedCommands } = await startAdbInput({ motionEvents });
      const target = { x: 12, y: 34 };
      await expect(
        cli.request(DaemonMethod.INPUT, {
          lock,
          action: "longpress",
          target,
          durationMs: 650,
          deadlineMs: Date.now() + 10_000,
        }),
      ).resolves.toMatchObject({ via: "adb", delivery: "sent", point: target });
      const commands = submittedCommands();
      expect(commands).toHaveLength(1);
      if (motionEvents) {
        expect(commands[0]).toContain("input motionevent DOWN 12 34");
        expect(commands[0]).toContain("input motionevent UP 12 34");
        expect(commands[0]).not.toContain("input swipe");
      } else {
        expect(commands[0]).toBe("input swipe 12 34 12 34 650");
      }
    },
  );

  it("does not grant a cancelled lock or connect applications while locking", async () => {
    const { cli, cliSocket, scans } = await startDiscovery();
    const controller = new AbortController();
    // Deliver both frames together so cancellation precedes the end of discovery.
    cliSocket.cork();
    const pending = cli.request(DaemonMethod.LOCK_ACQUIRE, {}, { signal: controller.signal });
    controller.abort();
    cliSocket.uncork();
    await expect(pending).rejects.toThrow(/cancelled/);

    await expect(cli.request(DaemonMethod.LOCK_ACQUIRE)).resolves.toMatchObject({
      deviceId: "emulator-5554",
    });
    expect(scans()).toBe(0);
    await expect(cli.request(DaemonMethod.DAEMON_STATUS)).resolves.toMatchObject({
      locks: 1,
      apps: 0,
    });
  });

  it.each(["unlock", "force", "expiry"])(
    "rejects queued capture after %s without disturbing the next owner's snapshot",
    async (mode) => {
      const { daemon, cli, sdkA } = await startDiscovery();
      const device = "emulator-5554";
      const { lockId } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {
        ttl: mode === "expiry" ? "250ms" : "1m",
      });
      const first = await requestDaemon(cli, DaemonMethod.TREE_GET, {
        lock: lockId,
      });
      const { queued, next } = await daemon.locks.enqueueLocked(
        { lock: lockId },
        new AbortController().signal,
        async () => {
          const queued = cli.request(DaemonMethod.TREE_GET, { lock: lockId });
          if (mode === "expiry") {
            await cli.request(DaemonMethod.LOCK_LIST);
            await expect.poll(() => daemon.locks.getLockForDevice(device)).toBeNull();
          } else {
            await cli.request(
              DaemonMethod.LOCK_RELEASE,
              mode === "force" ? { device, force: true } : { lock: lockId },
            );
          }
          const next = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
          return { queued, next };
        },
      );

      await expect(queued).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
      expect(sdkA.captures).toBe(1);
      await expect(
        cli.request(DaemonMethod.TREE_GET, { lock: next.lockId, rootId: 1 }),
      ).resolves.not.toMatchObject({ snapshotId: first.snapshotId });
      await expect(
        cli.request(DaemonMethod.TREE_GET, { lock: next.lockId }),
      ).resolves.toMatchObject({
        snapshotId: "snap_03",
      });
      expect(sdkA.captures).toBe(3);
    },
  );

  function holdHandshake(server: Server) {
    return new Promise<Socket>((resolve) => {
      server.prependOnceListener("connection", (socket) => {
        socket.cork();
        resolve(socket);
      });
    });
  }

  it.each([
    [DaemonMethod.TREE_GET, "abort"],
    [DaemonMethod.FIND, "abort"],
    [DaemonMethod.INPUT, "abort"],
    [DaemonMethod.INPUT, "timeout"],
    [DaemonMethod.INPUT, "unlock"],
  ] as const)(
    "releases the queue during %s on %s without stopping shared discovery",
    async (method, mode) => {
      const { cli, sdkA, sdkB, activeSockets } = await startDiscovery();
      const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const app = "com.example.a";
      await cli.request(DaemonMethod.TREE_GET, { lock, app });
      activeSockets.push({ deviceId: "emulator-5554", socketName: "mobileuse_1002", pid: 1002 });
      const handshake = holdHandshake(sdkB.server);
      const controller = new AbortController();
      const pending = cli.request(
        method,
        {
          lock,
          app: "com.example.b",
          ...(method === DaemonMethod.FIND && { text: "b" }),
          ...(method === DaemonMethod.INPUT && {
            action: "swipe",
            target: { ref: 1 },
            direction: "up",
            durationMs: 300,
            deadlineMs: Date.now() + (mode === "timeout" ? 500 : 10000),
          }),
        },
        { signal: controller.signal },
      );
      const socket = await handshake;
      const apps = cli.request(DaemonMethod.APPS_LIST);
      try {
        let nextLock = lock;
        if (mode === "abort") {
          controller.abort();
          await expect(pending).rejects.toThrow(/cancelled/);
        } else {
          const rejected = expect(pending).rejects.toMatchObject({
            code: mode === "timeout" ? "TIMEOUT" : "LOCK_REQUIRED",
            data: { delivery: "not_sent" },
          });
          if (mode === "unlock") {
            await cli.request(DaemonMethod.LOCK_RELEASE, { lock });
            nextLock = (await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {})).lockId;
          }
          await rejected;
        }
        const cached = cli.request(
          DaemonMethod.TREE_GET,
          { lock: nextLock, app, rootId: 1 },
          { timeoutMs: 1000 },
        );
        await expect(cached).resolves.toMatchObject({ snapshotId: "snap_02" });
      } finally {
        socket.uncork();
        await expect(apps).resolves.toMatchObject({
          apps: expect.arrayContaining([expect.objectContaining({ appId: "com.example.b" })]),
        });
      }
      expect(sdkA.captures).toBe(2);
      expect(sdkB.captures).toBe(0);
    },
  );

  it.each(["emulator-5554", "other-device"])(
    "never releases a new lock on %s when a cancelled force unlock resumes",
    async (device) => {
      const { daemon, cli } = await startDiscovery();
      const { lockId } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
      const started = Promise.withResolvers<AbortSignal>();
      const refresh = Promise.withResolvers<void>();
      // A shared refresh may still complete after this request loses its right to unlock.
      daemon.appLink.refreshDevices = (_deviceId, signal) => {
        started.resolve(signal);
        return refresh.promise;
      };
      const controller = new AbortController();
      const pending = cli.request(
        DaemonMethod.LOCK_RELEASE,
        { force: true },
        { signal: controller.signal },
      );
      const signal = await started.promise;
      controller.abort();
      await expect(pending).rejects.toThrow(/cancelled/);
      // The next request on this connection is processed after the cancellation frame.
      await requestDaemon(cli, DaemonMethod.LOCK_RELEASE, { lock: lockId });
      expect(signal.aborted).toBe(true);
      const original = daemon.registry.resolveSingleDevice();
      daemon.registry.updateDevices([{ ...original, id: device }]);
      const replacement = daemon.locks.acquire(device);
      refresh.resolve();
      const { locks } = await requestDaemon(cli, DaemonMethod.LOCK_LIST, {});
      expect(locks).toMatchObject([{ deviceId: device, lockId: replacement.lockId }]);
    },
  );

  it("finishes discovery after TTL expiry even if the next owner unlocks", async () => {
    const { cli, sdkA, daemon } = await startDiscovery();
    const { lockId: lock } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {
      ttl: "250ms",
    });
    const held = holdHandshake(sdkA.server);
    const pending = cli.request(DaemonMethod.TREE_GET, { lock });
    const socket = await held;
    await expect.poll(() => daemon.locks.list()).toEqual([]);
    const next = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    await cli.request(DaemonMethod.LOCK_RELEASE, { lock: next.lockId });
    socket.uncork();
    await expect(pending).resolves.toMatchObject({ snapshotId: "snap_01" });
  });

  it("stops discovery for the current query on explicit unlock", async () => {
    const { daemon, cli, sdkB, activeSockets } = await startDiscovery();
    const deviceId = "emulator-5554";
    const { lockId } = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});
    activeSockets.push({ deviceId, socketName: "mobileuse_1002", pid: 1002 });
    sdkB.server.once("connection", () => {
      daemon.locks.release({ lockId });
      daemon.locks.acquire(deviceId);
    });
    const app = "com.example.b";
    await expect(cli.request(DaemonMethod.TREE_GET, { lock: lockId, app })).rejects.toMatchObject({
      code: "LOCK_REQUIRED",
    });
    expect(sdkB.captures).toBe(0);
    const next = daemon.locks.getLockForDevice(deviceId);
    if (!next) throw new Error("Expected the replacement lock");
    await expect(
      cli.request(DaemonMethod.TREE_GET, { lock: next.lockId, app }),
    ).resolves.toMatchObject({ snapshotId: "snap_01" });
  });

  it("preserves refs after queued cancellation and discovers a newly launched second app", async () => {
    const { daemon, cli, activeSockets, scans } = await startDiscovery();
    await expect(cli.request("test.unhandled", {})).rejects.toMatchObject({
      code: "UNSUPPORTED",
    });
    const lock = await requestDaemon(cli, DaemonMethod.LOCK_ACQUIRE, {});

    const treeA = await requestDaemon(cli, DaemonMethod.TREE_GET, {
      lock: lock.lockId,
      app: "com.example.a",
    });
    expect(treeA).toMatchObject({ text: expect.stringContaining('"com.example.a"') });

    await daemon.locks.enqueueLocked(
      { lock: lock.lockId },
      new AbortController().signal,
      async () => {
        const controller = new AbortController();
        const queued = cli.request(
          DaemonMethod.TREE_GET,
          { lock: lock.lockId },
          { signal: controller.signal },
        );
        // A status round trip on the same socket orders cancellation before the queue resumes.
        controller.abort();
        await expect(queued).rejects.toThrow(/cancelled/);
        await cli.request(DaemonMethod.DAEMON_STATUS, {});
      },
    );
    const same = await cli.request(DaemonMethod.TREE_GET, { lock: lock.lockId, rootId: 1 });
    expect(same).toMatchObject({ snapshotId: "snap_02" });

    // Launch App B while App A is already connected on the same device.
    activeSockets.push({ deviceId: "emulator-5554", socketName: "mobileuse_1002", pid: 1002 });
    const scansBeforeB = scans();
    const treeB = await requestDaemon(cli, DaemonMethod.TREE_GET, {
      lock: lock.lockId,
      app: "com.example.b",
    });
    expect(scans()).toBe(scansBeforeB + 1);
    expect(treeB).toMatchObject({ text: expect.stringContaining('"com.example.b"') });

    // AMBIGUOUS must propagate directly without triggering another scanApps().
    const scansBeforeAmbiguous = scans();
    await expect(cli.request(DaemonMethod.TREE_GET, { lock: lock.lockId })).rejects.toMatchObject({
      code: "AMBIGUOUS",
    });
    expect(scans()).toBe(scansBeforeAmbiguous);
  });
});
