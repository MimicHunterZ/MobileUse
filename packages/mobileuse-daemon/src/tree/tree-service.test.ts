import type { PageNode, RawNode, UiGetTreeResult } from "@mimichunterz/mobileuse-protocol";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { checkSnapshotView } from "../../test/snapshot.ts";
import type { FrozenTree, GlobalRef } from "../snapshot/ref-space.ts";
import { subtree } from "../snapshot/snapshot-nodes.ts";
import { diffLines } from "./tree-diff.ts";
import { serializeTreeJson, serializeTreeText, serializeTreeYaml } from "./tree-service.ts";
import { normalizeTreeToPixels, type PixelTree } from "./tree-units.ts";

const baseScreen = {
  width: 1080,
  height: 2400,
  unit: "px" as const,
  scale: 2.625,
  rotation: 0 as const,
};

function selectSubtree(raw: PixelTree, ref: number) {
  return subtree(raw as FrozenTree, ref as GlobalRef);
}

function makeNode(overrides: Partial<RawNode> & { id: number; simpleName: string }): RawNode {
  return {
    className: `android.widget.${overrides.simpleName}`,
    bounds: { x: 0, y: 0, width: 100, height: 50 },
    state: { enabled: true },
    actions: [],
    origin: "view",
    ...overrides,
  };
}

describe("TreeService compression and YAML 1.2 serialization", () => {
  it("reports screen clipping once per identical frame and recalculates it for a subtree", () => {
    const bounds = { x: 48, y: 2555, width: 1110, height: 157 };
    const raw: PixelTree = {
      screen: { ...baseScreen, width: 1206, height: 2622 },
      roots: [
        makeNode({
          id: 1,
          simpleName: "Row",
          bounds,
          children: [
            makeNode({ id: 2, simpleName: "Action", bounds, actions: ["click"] }),
            makeNode({
              id: 3,
              simpleName: "Text",
              text: "部分遮挡与孔洞",
              bounds: { x: 96, y: 2603, width: 354, height: 61 },
            }),
          ],
        }),
      ],
    };
    expect(serializeTreeText("s", raw)).toContain(
      'Row @1 clipped=bottom:43%\n  Action @2 click\n  Text @3 clipped=bottom:31% "部分遮挡与孔洞"',
    );
    const yaml = serializeTreeYaml("s", raw);
    expect(yaml.match(/clipped=bottom:\d+%/g)).toEqual([
      "clipped=bottom:43%",
      "clipped=bottom:31%",
    ]);
    expect(parseYaml(yaml).tree).toHaveLength(1);
    expect(serializeTreeText("s", selectSubtree(raw, 2), { explicitRoot: true })).toContain(
      "clipped=bottom:43%",
    );
  });

  it("ignores internal clips and uses only the intersection with the screen", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "TextView",
          text: "部分裁剪的原生文本",
          bounds: { x: 42, y: 448, width: 683, height: 184 },
          touch: { clip: { x: 42, y: 448, width: 683, height: 105 } },
        }),
        makeNode({
          id: 2,
          simpleName: "Text",
          bounds: { x: 1030, y: -25, width: 100, height: 50 },
        }),
        makeNode({ id: 3, simpleName: "Icon", bounds: { x: -10, y: 0, width: 40, height: 50 } }),
        makeNode({
          id: 4,
          simpleName: "Outside",
          bounds: { x: 1080, y: 0, width: 20, height: 50 },
        }),
      ],
    };
    for (const serialize of [serializeTreeText, serializeTreeYaml]) {
      expect(serialize("s", raw, { full: true }).match(/clipped=[a-z+]+:\d+%/g)).toEqual([
        "clipped=top+right:25%",
        "clipped=left:75%",
      ]);
    }
    expect(serializeTreeJson("s", raw).tree).toEqual(raw.roots);
  });

  it("produces valid YAML 1.2 without coordinates or app header and preserves hierarchy (no single-text hoisting)", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          children: [
            makeNode({
              id: 4,
              simpleName: "EditText",
              hint: "用户名",
              text: "alice",
              state: { enabled: true, focused: true },
              actions: ["setText"],
            }),
            makeNode({
              id: 5,
              simpleName: "LinearLayout",
              actions: ["click"],
              children: [
                makeNode({
                  id: 6,
                  simpleName: "TextView",
                  text: "登录",
                }),
              ],
            }),
            makeNode({
              id: 7,
              simpleName: "MaterialButton",
              text: "获取验证码",
              state: { enabled: false },
              actions: ["click"],
            }),
          ],
        }),
      ],
    };

    const yaml = serializeTreeYaml("snap_01", raw);
    // Must parse with standard YAML 1.2 parser
    const parsed = parseYaml(yaml) as { snapshotId: string; tree: unknown[] };
    expect(parsed.snapshotId).toBe("snap_01");
    expect(yaml).not.toContain("app:");
    expect(yaml).not.toContain("bounds");
    // No single-text hoisting: LinearLayout @5 and TextView @6 stay separate levels
    expect(yaml).toContain("LinearLayout @5 [click]:");
    expect(yaml).toContain('TextView @6: "登录"');
    expect(yaml).toContain('EditText @4 [hint="用户名", focused, setText]: "alice"');
    expect(yaml).toContain('MaterialButton @7 [disabled, click]: "获取验证码"');
  });

  it("folds deep pure layout wrappers BEFORE applying --depth N", () => {
    const leaf = makeNode({ id: 10, simpleName: "Button", text: "确认", actions: ["click"] });
    let wrapped: RawNode = leaf;
    for (let i = 9; i >= 4; i--) {
      wrapped = makeNode({
        id: i,
        simpleName: "FrameLayout",
        source: "adapter:Layout",
        children: [wrapped],
      });
    }
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [makeNode({ id: 1, simpleName: "DecorView", children: [wrapped] })],
    };

    const yaml = serializeTreeYaml("snap_02", raw, { depth: 3 });
    expect(() => parseYaml(yaml)).not.toThrow();
    expect(yaml).toContain("DecorView @1 [+6 folded]:");
    expect(yaml).toContain('Button @10 [click]: "确认"');
  });

  it("folds inherited disabled layout wrappers inside a disabled control", () => {
    const label = makeNode({
      id: 10,
      origin: "swiftui",
      simpleName: "Text",
      text: "受启用状态控制",
      state: { enabled: false },
    });
    let wrapped: RawNode = label;
    for (let i = 9; i >= 4; i--) {
      wrapped = makeNode({
        id: i,
        origin: "swiftui",
        simpleName: `Wrapper${i}`,
        state: { enabled: false },
        children: [wrapped],
      });
    }
    const button = makeNode({
      id: 3,
      origin: "swiftui",
      simpleName: "Button",
      role: "button",
      testId: "a16-action",
      state: { enabled: false },
      actions: ["click"],
      children: [wrapped],
    });
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [makeNode({ id: 1, origin: "uikit", simpleName: "UIWindow", children: [button] })],
    };

    const yaml = serializeTreeYaml("snap_disabled", raw);
    expect(() => parseYaml(yaml)).not.toThrow();
    expect(yaml).toContain('Button @3 [id="a16-action", disabled, click, +6 folded]:');
    expect(yaml).toContain('Text @10 [disabled]: "受启用状态控制"');
    expect(yaml).not.toContain("Wrapper4");
  });

  it("renders a full deep Flutter tree through its last leaf", () => {
    let root = makeNode({ id: 1000, origin: "flutter", simpleName: "Text", text: "底部" });
    for (let id = 999; id > 0; id--) {
      root = makeNode({ id, origin: "flutter", simpleName: "Padding", children: [root] });
    }
    const raw = { screen: baseScreen, roots: [root] };
    const yaml = serializeTreeYaml("snap_deep", raw, { full: true });
    expect(yaml.match(/- Padding @/g)).toHaveLength(999);
    expect(yaml.endsWith('    - Text @1000: "底部"\n')).toBe(true);
  });

  it("collapses blocked modal layer and counts hidden/offscreen/deeper nodes", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          visibility: { kind: "blocked", byId: 30, byName: "DialogMaskView", inferred: true },
          children: [
            makeNode({ id: 2, simpleName: "TextView", text: "底层1" }),
            makeNode({ id: 3, simpleName: "TextView", text: "底层2" }),
          ],
        }),
        makeNode({
          id: 30,
          simpleName: "DialogDecorView",
          children: [
            makeNode({
              id: 31,
              simpleName: "RecyclerView",
              state: { enabled: true, scrollable: true },
              actions: ["scroll"],
              children: [
                makeNode({ id: 32, simpleName: "TextView", text: "可见项" }),
                makeNode({
                  id: 33,
                  simpleName: "TextView",
                  text: "下方项",
                  visibility: { kind: "offscreen", direction: "below" },
                }),
                makeNode({
                  id: 34,
                  simpleName: "View",
                  visibility: { kind: "hidden" },
                }),
              ],
            }),
          ],
        }),
      ],
    };

    const yaml = serializeTreeYaml("snap_03", raw);
    expect(() => parseYaml(yaml)).not.toThrow();
    expect(yaml).toContain("DecorView @1 [blocked? by @30, +2 nodes]");
    expect(yaml).toContain("RecyclerView @31 [scroll, +1 hidden, +1 below]:");
  });

  it("lifts visible descendants of offscreen views and counts fully clipped branches once", () => {
    const visible = makeNode({ id: 4, simpleName: "TextView", text: "可见后代" });
    const outside = makeNode({
      id: 2,
      simpleName: "FrameLayout",
      visibility: { kind: "offscreen", direction: "right" },
      children: [makeNode({ id: 3, simpleName: "FrameLayout", children: [visible] })],
    });
    const clipped = makeNode({
      id: 5,
      simpleName: "FrameLayout",
      visibility: { kind: "offscreen", direction: "below" },
      children: [
        makeNode({
          id: 6,
          simpleName: "TextView",
          visibility: { kind: "offscreen" },
          text: "已裁剪",
        }),
      ],
    });
    const root = makeNode({
      id: 1,
      simpleName: "ScrollView",
      state: { enabled: true, scrollable: true },
      children: [outside, clipped],
    });
    const raw = { screen: baseScreen, roots: [root] };
    const compact = serializeTreeJson("snap_overflow", raw);
    expect(compact.tree[0]?.children).toEqual([visible]);
    expect(compact.counters).toEqual({ "@1": { right: 1, below: 1, folded: 1 } });
    expect(serializeTreeYaml("snap_overflow", raw)).toContain('TextView @4: "可见后代"');
    expect(serializeTreeJson("snap_overflow", raw, { full: true }).tree).toEqual([root]);
    const local = serializeTreeJson("snap_overflow", selectSubtree(raw, 2), { explicitRoot: true });
    expect(local.tree).toEqual([{ ...outside, children: [visible] }]);
  });

  it("safely escapes special YAML characters and truncates strings > 160 chars", () => {
    const longText = "A".repeat(200);
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "$Obfuscated:View",
          children: [
            makeNode({
              id: 2,
              simpleName: "TextView",
              text: 'price: "¥99" #tag\nline2 🚀',
              hint: "a: b #c",
            }),
            makeNode({
              id: 3,
              simpleName: "TextView",
              text: longText,
            }),
          ],
        }),
      ],
    };

    const yaml = serializeTreeYaml("snap_04", raw);
    const parsed = parseYaml(yaml);
    expect(parsed).toBeTruthy();
    expect(yaml).toContain("…(len=200)");
  });

  it("converts pt screen and bounds to physical pixels in json format", () => {
    const raw: UiGetTreeResult = {
      screen: {
        width: 390,
        height: 844,
        unit: "pt",
        scale: 3,
        rotation: 0,
        windowOrigin: { x: 10, y: 20 },
      },
      roots: [
        makeNode({
          id: 1,
          simpleName: "UIWindow",
          bounds: { x: 10, y: 20, width: 100, height: 50 },
        }),
      ],
    };

    const json = serializeTreeJson("snap_01", normalizeTreeToPixels(raw));
    expect(json.screen).toEqual({
      width: 1170,
      height: 2532,
      unit: "px",
      scale: 3,
      rotation: 0,
      windowOrigin: { x: 30, y: 60 },
    });
    expect(json.tree[0]?.bounds).toEqual({ x: 30, y: 60, width: 300, height: 150 });
    expect(raw.screen.unit).toBe("pt");
  });

  it("keeps text fields apart: id/label/hint only in meta, scalar is text or value", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          children: [
            makeNode({
              id: 2,
              simpleName: "ImageButton",
              testId: "back_btn",
              label: "返回",
              actions: ["click"],
            }),
            makeNode({
              id: 3,
              simpleName: "EditText",
              testId: "input_user",
              hint: "用户名",
              text: "alice",
              actions: ["setText"],
            }),
            makeNode({ id: 4, simpleName: "ImageView", label: "头像" }),
            makeNode({ id: 5, simpleName: "View", testId: "spacer" }),
            makeNode({ id: 6, simpleName: "SeekBar", value: "30%" }),
          ],
        }),
      ],
    };
    const yaml = serializeTreeYaml("snap_05", raw);
    expect(yaml).toContain('ImageButton @2 [id="back_btn", label="返回", click]');
    expect(yaml).not.toContain('ImageButton @2 [id="back_btn", label="返回", click]:');
    expect(yaml).toContain('EditText @3 [id="input_user", hint="用户名", setText]: "alice"');
    // label alone keeps a node; testId alone does not
    expect(yaml).toContain('ImageView @4 [label="头像"]');
    expect(yaml).not.toContain("spacer");
    expect(yaml).toContain('SeekBar @6: "30%"');
  });

  it("reports non-zero counters keyed by ref in json format", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          children: [
            makeNode({
              id: 2,
              simpleName: "FrameLayout",
              children: [makeNode({ id: 3, simpleName: "TextView", text: "hi" })],
            }),
            makeNode({ id: 4, simpleName: "View", visibility: { kind: "hidden" } }),
          ],
        }),
      ],
    };
    const json = serializeTreeJson("snap_06", raw);
    expect(json.counters).toEqual({ "@1": { folded: 1, hidden: 1 } });
    expect(json.tree[0]).not.toHaveProperty("metaCounters");
  });

  it("renders a 1000-level page chain before its siblings and the tree", () => {
    let page: PageNode = { id: 1100, className: "Leaf", simpleName: "Leaf", rootId: 1 };
    for (let id = 1099; id >= 101; id--) {
      page = { id, className: "Page", simpleName: "Page", children: [page] };
    }
    const raw: PixelTree = {
      screen: baseScreen,
      pages: [page, { id: 1101, className: "Other", simpleName: "Other: Page" }],
      roots: [makeNode({ id: 1, simpleName: "View" })],
      truncated: true,
    };
    const yaml = serializeTreeYaml("snap", raw);
    expect(yaml.startsWith("snapshotId: snap\npages:\n  - Page @101:\n      - Page @102:\n")).toBe(
      true,
    );
    expect(yaml.match(/- Page @/g)).toHaveLength(999);
    expect(
      yaml.endsWith(
        `\n${" ".repeat(2 + 999 * 4)}- Leaf @1100 [root=@1]\n  - "Other: Page @1101"\ntruncated: true\ntree:\n  - View @1\n`,
      ),
    ).toBe(true);
  });

  it("serializes pages hierarchy and preserves pure-layout fragment root anchors", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      pages: [
        {
          id: 10,
          className: "com.example.MainActivity",
          simpleName: "MainActivity",
          rootId: 1,
          children: [
            {
              id: 11,
              className: "com.example.HomeFragment",
              simpleName: "HomeFragment",
              rootId: 2,
            },
          ],
        },
      ],
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          children: [
            makeNode({
              id: 2,
              simpleName: "FrameLayout",
              children: [makeNode({ id: 3, simpleName: "TextView", text: "首页" })],
            }),
          ],
        }),
      ],
    };
    const yaml = serializeTreeYaml("snap_07", raw);
    expect(parseYaml(yaml)).toMatchObject({ snapshotId: "snap_07" });
    expect(yaml).toContain("MainActivity @10 [root=@1]:");
    expect(yaml).toContain("HomeFragment @11 [root=@2]");
    // FrameLayout @2 is referenced by HomeFragment.rootId, so it must NOT be folded away
    expect(yaml).toContain("FrameLayout @2:");
    const json = serializeTreeJson("snap_07", raw);
    expect(json.pages).toEqual(raw.pages);

    const local = selectSubtree(raw, 10);
    const options = { explicitRoot: true };
    const localYaml = serializeTreeYaml("snap_07", local, options);
    expect(localYaml).toContain("FrameLayout @2:");
    expect(parseYaml(localYaml)).not.toHaveProperty("pages");
    const localJson = serializeTreeJson("snap_07", local, options);
    expect(localJson.tree).toEqual(json.tree);
    expect(localJson).not.toHaveProperty("pages");
  });

  it("keeps provider mount points on origin transition while folding same-origin pure layout nodes", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          origin: "view",
          children: [
            makeNode({
              id: 2,
              simpleName: "ComposeView",
              origin: "view",
              children: [
                makeNode({
                  id: 3,
                  simpleName: "AndroidComposeView",
                  origin: "compose",
                  children: [
                    makeNode({
                      id: 4,
                      simpleName: "ComposeNode",
                      origin: "compose",
                      children: [
                        makeNode({
                          id: 5,
                          simpleName: "ComposeNode",
                          origin: "compose",
                          children: [
                            makeNode({
                              id: 6,
                              simpleName: "Compose.Button",
                              origin: "compose",
                              text: "提交",
                              actions: ["click"],
                            }),
                          ],
                        }),
                      ],
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    };

    const yaml = serializeTreeYaml("snap_08", raw);
    expect(() => parseYaml(yaml)).not.toThrow();
    // ComposeView with same origin ("view") folds into DecorView; AndroidComposeView (origin view->compose) is kept.
    expect(yaml).toContain("DecorView @1 [+1 folded]:");
    expect(yaml).not.toContain("ComposeView @2");
    expect(yaml).toContain("AndroidComposeView @3 [+2 folded]:");
    expect(yaml).not.toContain("ComposeNode");
    expect(yaml).toContain('Compose.Button @6 [click]: "提交"');
  });

  it("excludes both hidden and offscreen subtrees from blocked modal +N nodes count", () => {
    const raw: PixelTree = {
      screen: baseScreen,
      roots: [
        makeNode({
          id: 1,
          simpleName: "DecorView",
          visibility: { kind: "blocked", byId: 30, byName: "DialogMaskView", inferred: true },
          children: [
            makeNode({
              id: 2,
              simpleName: "LinearLayout",
              children: [makeNode({ id: 3, simpleName: "TextView", text: "可见文字" })],
            }),
            makeNode({
              id: 4,
              simpleName: "FrameLayout",
              visibility: { kind: "hidden" },
              children: [makeNode({ id: 5, simpleName: "TextView", text: "隐藏文字" })],
            }),
            makeNode({
              id: 6,
              simpleName: "FrameLayout",
              visibility: { kind: "offscreen", direction: "below" },
              children: [makeNode({ id: 7, simpleName: "TextView", text: "屏外文字" })],
            }),
          ],
        }),
      ],
    };

    const yaml = serializeTreeYaml("snap_09", raw);
    expect(yaml).toContain("DecorView @1 [blocked? by @30, +2 nodes]");
    const json = serializeTreeJson("snap_09", raw);
    expect(json.counters).toEqual({ "@1": { nodes: 2 } });
  });
});

describe("snapshot grouping and compact text", () => {
  function sample(...children: RawNode[]): PixelTree {
    return { screen: baseScreen, roots: [makeNode({ id: 1, simpleName: "Root", children })] };
  }

  function card(id: number, x: number): RawNode {
    const bounds = { x, y: 0, width: 100, height: 100 };
    return makeNode({
      id,
      simpleName: "Card",
      bounds,
      children: [
        makeNode({
          id: id + 1,
          simpleName: "Layout",
          bounds,
          children: [
            makeNode({ id: id + 2, simpleName: "Image", label: "Media", testId: "photo" }),
            makeNode({
              id: id + 3,
              simpleName: "Title",
              text: `Title ${id}`,
              testId: `title_${id}`,
            }),
            makeNode({ id: id + 4, simpleName: "Decoration", visibility: { kind: "hidden" } }),
          ],
        }),
      ],
    });
  }

  it("restores equal-bounds outer groups for touching rows before counting and applying depth", () => {
    const raw = sample(card(10, 0), card(20, 100));
    const original = structuredClone(raw);
    const json = serializeTreeJson("snap", raw);
    expect(json.tree[0]?.children?.map((c) => [c.id, c.children?.map((t) => t.id)])).toEqual([
      [10, [12, 13]],
      [20, [22, 23]],
    ]);
    expect(json.counters).toEqual({
      "@10": { folded: 1, hidden: 1 },
      "@20": { folded: 1, hidden: 1 },
    });
    expect(serializeTreeText("snap", raw, { depth: 2 })).toContain(
      "Card @10 +1 hidden +2 deeper\n  Card @20 +1 hidden +2 deeper",
    );
    expect(serializeTreeText("snap", raw, { full: true })).toContain("Layout @11");
    expect(serializeTreeYaml("snap", raw)).toContain("Card @20");
    expect(raw).toEqual(original);
  });

  it.each(["folded", "offscreen"] as const)(
    "keeps sibling order and counts across a deep chain of %s forks",
    (kind) => {
      const depth = 12_000;
      const leaf = (id: number) => makeNode({ id, simpleName: "Text", text: "item" });
      let branch = leaf(2);
      for (let i = 0; i < depth; i++) {
        branch = makeNode({
          id: 3 + 2 * i,
          simpleName: "Layout",
          ...(kind === "offscreen" && { visibility: { kind } }),
          children: [branch, leaf(4 + 2 * i)],
        });
      }
      const json = serializeTreeJson("snap", sample(branch));
      expect(json.tree[0]?.children?.map((node) => node.id)).toEqual(
        Array.from({ length: depth + 1 }, (_, i) => 2 + 2 * i),
      );
      expect(json.counters).toEqual({ "@1": { [kind]: depth } });
    },
  );

  it("matches outer rows on the original descendants even if only one row restores inner groups", () => {
    const row = (id: number, x: number, gap: number) =>
      makeNode({
        id,
        simpleName: "Row",
        bounds: { x, y: 0, width: 200, height: 100 },
        children: [card(id + 1, x), card(id + 6, x + gap)],
      });
    const raw = sample(row(10, 0, 100), row(30, 200, 50));
    const json = serializeTreeJson("snap", raw);
    expect(
      json.tree[0]?.children?.map((n) => [n.id, n.children?.map((child) => child.id)]),
    ).toEqual([
      [10, [11, 16]],
      [30, [33, 34, 38, 39]],
    ]);
    expect(json.counters).toEqual({
      "@11": { folded: 1, hidden: 1 },
      "@16": { folded: 1, hidden: 1 },
      "@30": { folded: 4, hidden: 2 },
    });
  });

  it("lifts candidates past offscreen wrappers without grouping independent window roots", () => {
    const outside = (id: number, item: RawNode) =>
      makeNode({
        id,
        simpleName: "Outside",
        bounds: item.bounds,
        visibility: { kind: "offscreen", direction: "below" },
        children: [item],
      });
    const children = [outside(2, card(10, 0)), outside(3, card(20, 100))];
    const grouped = serializeTreeJson("snap", sample(...children));
    expect(grouped.tree[0]?.children?.map((item) => item.id)).toEqual([10, 20]);
    expect(grouped.counters?.["@1"]).toEqual({ offscreen: 2 });
    const detached = serializeTreeJson("snap", { screen: baseScreen, roots: children });
    expect(detached.tree.map((item) => item.id)).toEqual([12, 13, 22, 23]);
    expect(detached.counters).toBeUndefined();
  });

  it("stops equal-bounds group promotion at an offscreen or differently sized wrapper", () => {
    const wrapped = (item: RawNode, barrier: RawNode) =>
      makeNode({
        id: item.id - 2,
        simpleName: "Outer",
        bounds: item.bounds,
        children: [{ ...barrier, children: [item] }],
      });
    const first = card(10, 0);
    const second = card(20, 100);
    const raw = sample(
      wrapped(
        first,
        makeNode({
          id: 9,
          simpleName: "Outside",
          bounds: first.bounds,
          visibility: { kind: "offscreen" },
        }),
      ),
      wrapped(
        second,
        makeNode({
          id: 19,
          simpleName: "Narrow",
          bounds: { ...second.bounds, width: 99 },
        }),
      ),
    );
    const grouped = serializeTreeJson("snap", raw);
    expect(grouped.tree[0]?.children?.map((item) => item.id)).toEqual([10, 20]);
    expect(grouped.counters).toEqual({
      "@1": { offscreen: 1, folded: 3 },
      "@10": { folded: 1, hidden: 1 },
      "@20": { folded: 1, hidden: 1 },
    });
  });

  it("requires both spatial separation and ordered structure on the same pair", () => {
    const other = card(30, 150);
    other.children?.[0]?.children?.reverse();
    const raw = sample(card(10, 0), card(20, 25), other);
    expect(serializeTreeText("snap", raw)).not.toContain("Card @");
    const different = { ...card(30, 100), className: "other.Card" };
    expect(serializeTreeText("snap", sample(card(10, 0), different))).not.toContain("Card @");
    expect(
      serializeTreeText(
        "snap",
        sample(
          card(10, 0),
          makeNode({ id: 40, simpleName: "Dialog", role: "dialog", children: [card(20, 100)] }),
        ),
      ),
    ).not.toContain("Card @");
  });

  const fl = (id: number, simpleName: string, extra: Partial<RawNode> = {}): RawNode =>
    makeNode({ id, origin: "flutter", simpleName, className: `flutter.${simpleName}`, ...extra });

  it("folds plain group roles and wrapper class names without independent info", () => {
    const raw = sample(
      fl(2, "RootWidget", {
        children: [
          fl(3, "WebViewScaleScope", {
            flutter: { local: true },
            children: [
              fl(4, "_AppDialogHost", {
                role: "group",
                flutter: { local: true },
                children: [
                  fl(5, "AnimatedBuilder", {
                    role: "group",
                    flutter: { local: true },
                    children: [fl(6, "Text", { text: "Hello" })],
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    );
    const text = serializeTreeText("snap", raw);
    expect(text).toContain("RootWidget @2\n");
    for (const folded of ["WebViewScaleScope", "_AppDialogHost", "AnimatedBuilder"]) {
      expect(text).not.toContain(folded);
    }
    expect(text).toContain('Text @6 "Hello"');
    expect(serializeTreeJson("snap", raw).counters).toEqual({ "@2": { folded: 3 } });
  });

  it("prefers local Flutter wrappers in equal-bounds repeating groups and keeps outer counters on the parent", () => {
    const local = { flutter: { local: true } };
    const offstage = (id: number) => fl(id, "Offstage", { visibility: { kind: "hidden" } });
    const line = (id: number, y: number, num: string, code: string) => {
      const bounds = { x: 0, y, width: 400, height: 40 };
      const row = fl(id + 3, "Row", {
        bounds,
        ...local,
        children: [fl(id + 4, "Text", { text: num }), fl(id + 5, "Text", { text: code })],
      });
      const codeLine = fl(id + 2, "CodeLine", { bounds, ...local, children: [row] });
      const boundary = fl(id + 1, "RepaintBoundary", { bounds, children: [codeLine] });
      return fl(id, "KeyedSubtree", { bounds, children: [boundary, offstage(id + 6)] });
    };
    const product = (id: number, y: number, title: string) => {
      const bounds = { x: 0, y, width: 400, height: 100 };
      const col = fl(id + 2, "Column", {
        bounds,
        ...local,
        children: [
          fl(id + 3, "Text", { text: title }),
          fl(id + 4, "ElevatedButton", { actions: ["click"] }),
        ],
      });
      const mat = fl(id + 1, "Material", { bounds, children: [col] });
      return fl(id, "ProductCard", { bounds, ...local, children: [mat, offstage(id + 5)] });
    };
    const verify = (roots: RawNode[], counters: Record<string, Record<string, number>>) => {
      const raw: PixelTree = { screen: baseScreen, roots };
      const json = serializeTreeJson("snap", raw);
      const full = serializeTreeJson("snap", raw, { full: true });
      expect(json.counters).toEqual(counters);
      checkSnapshotView({ ...json, snapshotPath: "snapshot" }, "compact", full);
      checkSnapshotView(parseYaml(serializeTreeYaml("snap", raw)), "compact", full);
      return serializeTreeText("snap", raw);
    };
    const listOf = (...children: RawNode[]) => [
      fl(1, "ListView", { state: { enabled: true, scrollable: true }, children }),
    ];

    const groupedText = verify(listOf(line(10, 0, "1", "a"), line(20, 40, "2", "b")), {
      "@1": { folded: 4, hidden: 2 },
      "@12": { folded: 1 },
      "@22": { folded: 1 },
    });
    expect(groupedText).toContain("CodeLine @12\n");
    expect(groupedText).toContain("CodeLine @22\n");
    expect(groupedText).not.toContain("KeyedSubtree");

    // Single ungrouped instance merges both outerCounters and inner counters into parent.
    const singleText = verify(listOf(line(10, 0, "1", "a")), { "@1": { folded: 4, hidden: 1 } });
    expect(singleText).not.toContain("CodeLine");
    expect(singleText).not.toContain("KeyedSubtree");

    const cardText = verify(
      [fl(1, "Column", { children: [product(10, 0, "键盘"), product(20, 120, "鼠标")] })],
      {
        "@10": { folded: 2, hidden: 1 },
        "@20": { folded: 2, hidden: 1 },
      },
    );
    expect(cardText).toContain("ProductCard @10 +1 hidden\n");
    expect(cardText).toContain("ProductCard @20 +1 hidden\n");
  });

  it("shares exact per-class fields once and recalculates them for subtrees and depth", () => {
    const label = `Image "@22"\n${"共享".repeat(90)}`;
    const raw = sample(
      ...[2, 3, 4].map((id) =>
        makeNode({
          id,
          simpleName: "Photo",
          label,
          testId: `item_${id}`,
          actions: ["click", "longClick"],
          text: "@8",
        }),
      ),
    );
    const text = serializeTreeText("snap", raw);
    expect(text).toContain(
      `common:\n  Photo label=${JSON.stringify(label)} click longClick\ntree:\nRoot @1\n  Photo @2 id=item_2 "@8"`,
    );
    expect(text.split("共享").length - 1).toBe(90);
    const part = serializeTreeText("snap", selectSubtree(raw, 2), { explicitRoot: true });
    expect(part).not.toContain("common:");
    expect(part).toContain(
      `Photo @2 id=item_2 label=${JSON.stringify(label)} click longClick "@8"`,
    );
    expect(serializeTreeText("snap", raw, { depth: 1 })).not.toContain("common:");
    const extra = makeNode({ id: 6, simpleName: "Photo", className: "other.Photo", label });
    raw.roots[0]?.children?.push(extra);
    expect(serializeTreeText("snap", raw)).not.toContain("common:");
  });

  it("keeps fields inline if the header costs more, long prefixes match, or actions differ", () => {
    const short = sample(
      ...[2, 3, 4, 5, 6].map((id) =>
        makeNode({ id, simpleName: "ElevatedButton", actions: ["click"] }),
      ),
    );
    expect(serializeTreeText("snap", short)).not.toContain("common:");
    const prefix = "a".repeat(161);
    const raw = sample(
      ...[2, 3, 4].map((id) =>
        makeNode({
          id,
          simpleName: "X",
          label: prefix + id,
          actions: id === 2 ? ["click", "longClick"] : ["longClick", "click"],
        }),
      ),
    );
    expect(serializeTreeText("snap", raw)).not.toContain("common:");
  });

  it("keeps each blocker confidence and only shares a unique repeated byId", () => {
    const blocked = (id: number, byId: number) =>
      makeNode({
        id,
        simpleName: "Control",
        visibility: { kind: "blocked", byName: "Overlay", byId, inferred: id === 2 },
      });
    const hidden = makeNode({ id: 8, simpleName: "Overlay", visibility: { kind: "hidden" } });
    const raw = sample(blocked(2, 8), blocked(3, 8), hidden);
    expect(serializeTreeText("snap", raw)).toContain(
      "blocker: @8\ntree:\nRoot @1 +1 hidden\n  Control @2 blocked?\n  Control @3 blocked\n",
    );
    expect(serializeTreeText("snap", selectSubtree(raw, 2), { explicitRoot: true })).toContain(
      "Control @2 blocked? by @8",
    );
    expect(serializeTreeText("snap", raw, { full: true })).toContain("Overlay @8 hidden");
    expect(
      serializeTreeText("snap", sample(blocked(2, 8), blocked(3, 9), blocked(4, 8))),
    ).toContain(
      "Control @2 blocked? by @8\n  Control @3 blocked by @9\n  Control @4 blocked by @8",
    );
  });

  it("shows action parameters once and keeps unknown bindings accessible", () => {
    const raw = sample(
      makeNode({
        id: 2,
        simpleName: "Target",
        actions: ["swipe", "longPressDrag", "pinch", "rotate"],
        actionParams: {
          swipe: { direction: "left" },
          longPressDrag: { minimumDurationMs: 500, minimumDistance: 24 },
        },
        gesture: { priority: "default", tree: { kind: "pinch", minimumScaleDelta: 0.1 } },
      }),
      makeNode({
        id: 3,
        simpleName: "Independent",
        gesture: { priority: "default", tree: { kind: "unknown" } },
      }),
      makeNode({
        id: 4,
        simpleName: "Internal",
        gesture: { priority: "default", tree: { kind: "physicalButtonPress" } },
      }),
    );
    const text = serializeTreeText("snap", raw);
    expect(text).toContain(
      "Target @2 swipe direction=left longPressDrag minimumDurationMs=500 minimumDistance=24 pinch rotate",
    );
    const yaml = serializeTreeYaml("snap", raw);
    expect(yaml).toContain(
      "swipe, direction=left, longPressDrag, minimumDurationMs=500, minimumDistance=24",
    );
    for (const output of [text, yaml]) {
      expect(output).toContain("Independent @3");
      expect(output).not.toContain("gesture=");
      expect(output).not.toContain("Internal @4");
    }
    expect(serializeTreeJson("snap", raw, { full: true }).tree).toEqual(raw.roots);
  });

  it("keeps differing action parameters local", () => {
    const raw = sample(
      makeNode({
        id: 2,
        simpleName: "Item",
        actions: ["drag", "swipe", "longClick", "pinch"],
        actionParams: {
          drag: { axis: "horizontal" },
        },
      }),
      makeNode({
        id: 3,
        simpleName: "Item",
        actions: ["drag", "swipe", "longClick", "pinch"],
        actionParams: {
          drag: { axis: "vertical" },
        },
      }),
    );
    const text = serializeTreeText("snap", raw);
    expect(text).not.toContain("common:");
    expect(text).toContain("Item @2 drag axis=horizontal swipe longClick pinch");
    expect(text).toContain("Item @3 drag axis=vertical swipe longClick pinch");
  });

  it("scales pt actionParams minimumDistance to pixels consistently across json, yaml, and text", () => {
    const raw = normalizeTreeToPixels({
      screen: { width: 393, height: 852, unit: "pt", scale: 3, rotation: 0 },
      roots: [
        makeNode({
          id: 1,
          simpleName: "Root",
          children: [
            makeNode({
              id: 2,
              simpleName: "Card",
              actions: ["drag", "longPressDrag"],
              gesture: {
                priority: "default",
                tree: { kind: "drag", minimumDistance: 10 },
              },
              actionParams: {
                drag: { axis: "horizontal", minimumDistance: 10 },
                longPressDrag: { minimumDurationMs: 500, minimumDistance: 12 },
              },
            }),
          ],
        }),
      ],
    });
    const json = serializeTreeJson("snap", raw);
    expect(json.tree[0]?.children?.[0]?.actionParams).toEqual({
      drag: { axis: "horizontal", minimumDistance: 30 },
      longPressDrag: { minimumDurationMs: 500, minimumDistance: 36 },
    });
    expect(json.tree[0]?.children?.[0]?.gesture).toEqual({
      priority: "default",
      tree: { kind: "drag", minimumDistance: 30 },
    });
    expect(serializeTreeText("snap", raw)).toContain(
      "Card @2 drag axis=horizontal minimumDistance=30 longPressDrag minimumDurationMs=500 minimumDistance=36",
    );
    expect(serializeTreeYaml("snap", raw)).toContain(
      "Card @2 [drag, axis=horizontal, minimumDistance=30, longPressDrag, minimumDurationMs=500, minimumDistance=36]",
    );
  });

  it("summarizes only redundant containers and promotes presented pages of hidden roots", () => {
    const page = (id: number, rootId: number): PageNode => ({
      id,
      rootId,
      className: "Page",
      simpleName: "Page",
    });
    const content = page(12, 3);
    const modal = { ...page(14, 5), isPresented: true };
    const container = { ...page(11, 2), isContainer: true, children: [content] };
    const business = { ...page(10, 1), children: [container] };
    const raw = sample(
      makeNode({
        id: 2,
        simpleName: "Wrapper",
        children: [makeNode({ id: 3, simpleName: "Content", actions: ["click"] })],
      }),
      makeNode({ id: 4, simpleName: "Hidden", visibility: { kind: "hidden" } }),
      makeNode({ id: 5, simpleName: "Modal", text: "Title" }),
    );
    raw.pages = [business, { ...page(13, 4), children: [modal] }];
    const expected = [{ ...business, children: [content] }, modal];
    const full = serializeTreeJson("snap", raw, { full: true });
    const compact = { ...serializeTreeJson("snap", raw), snapshotPath: "snapshot" };
    checkSnapshotView(compact, "compact", full);
    checkSnapshotView(parseYaml(serializeTreeYaml("snap", raw)), "compact", full);
    const pages = compact.pages;
    expect.assert(pages);
    expect(() =>
      checkSnapshotView({ ...compact, pages: pages.slice(0, 1) }, "compact", full),
    ).toThrow("Missing page @14");
    expect(serializeTreeJson("snap", raw, { depth: 1 }).pages).toEqual(expected);
    expect(serializeTreeJson("snap", raw, { full: true }).pages).toEqual(raw.pages);
    for (const output of [serializeTreeText("snap", raw), serializeTreeYaml("snap", raw)]) {
      for (const id of [10, 12, 14]) expect(output).toContain(`Page @${id}`);
      for (const id of [11, 13]) expect(output).not.toContain(`Page @${id}`);
      expect(output).toContain("Wrapper @2");
    }
    expect(selectSubtree(raw, 11).roots[0]).toEqual(raw.roots[0]?.children?.[0]);
    expect(selectSubtree(raw, 13).roots[0]).toEqual(raw.roots[0]?.children?.[1]);
  });

  it.each(["hidden", "blocked", "offscreen"] as const)(
    "finds hidden page roots under %s ancestors without losing an independent modal",
    (kind) => {
      const modal: PageNode = {
        id: 13,
        rootId: 5,
        className: "Modal",
        simpleName: "Modal",
        isPresented: true,
      };
      const card: PageNode = {
        id: 12,
        rootId: 4,
        className: "Card",
        simpleName: "Card",
        children: [modal],
      };
      const parent: PageNode = {
        id: 11,
        rootId: 1,
        className: "Home",
        simpleName: "Home",
        children: [card],
      };
      const root = makeNode({ id: 4, simpleName: "CardRoot", visibility: { kind: "hidden" } });
      const raw = sample(
        makeNode({
          id: 2,
          simpleName: "Wrapper",
          visibility: kind === "blocked" ? { kind, byId: 5, byName: "Sheet" } : { kind },
          children: [
            makeNode({
              id: 3,
              simpleName: "Slot",
              visibility: { kind: "offscreen" },
              children: [root],
            }),
          ],
        }),
        makeNode({ id: 5, simpleName: "Sheet", actions: ["dismiss"] }),
      );
      raw.pages = [parent];
      const full = serializeTreeJson("snap", raw, { full: true });
      const compact = { ...serializeTreeJson("snap", raw), snapshotPath: "snapshot" };
      expect(compact.pages).toEqual([{ ...parent, children: [modal] }]);
      expect(full.pages).toEqual(raw.pages);
      expect(selectSubtree(raw, 12).roots[0]).toEqual(root);
      checkSnapshotView(compact, "compact", full);
      const pages = full.pages;
      expect.assert(pages);
      expect(() => checkSnapshotView({ ...compact, pages }, "compact", full)).toThrow(
        "Unexpected hidden page @12",
      );
      for (const output of [serializeTreeText("snap", raw), serializeTreeYaml("snap", raw)]) {
        expect(output).not.toContain("Card @12");
        expect(output).toContain("Modal @13");
      }
    },
  );

  it("promotes nested pages in order without attaching them to a neighboring page", () => {
    const modal = (id: number): PageNode => ({
      id,
      className: "Modal",
      simpleName: "Modal",
      isPresented: true,
    });
    const hidden = (id: number, rootId: number, ...children: PageNode[]): PageNode => ({
      id,
      rootId,
      className: "Hidden",
      simpleName: "Hidden",
      children,
    });
    const raw = sample(
      makeNode({ id: 2, simpleName: "First", visibility: { kind: "hidden" } }),
      makeNode({ id: 3, simpleName: "Second", visibility: { kind: "hidden" } }),
    );
    const nested = hidden(12, 2, modal(13), hidden(14, 3, modal(15), modal(16)), modal(17));
    raw.pages = [modal(11), nested, modal(18)];
    const original = structuredClone(raw.pages);
    expect(serializeTreeJson("snap", raw).pages).toEqual([11, 13, 15, 16, 17, 18].map(modal));
    expect(raw.pages).toEqual(original);
  });

  it("keeps navigation actions, split branches, modal boundaries and disjoint page roots", () => {
    const leaf: PageNode = { id: 12, rootId: 3, className: "Leaf", simpleName: "Leaf" };
    const other = { ...leaf, id: 13, rootId: 4 };
    const parent: PageNode = {
      id: 11,
      rootId: 2,
      className: "Host",
      simpleName: "Host",
      isContainer: true,
      children: [leaf],
    };
    const host = makeNode({
      id: 2,
      simpleName: "Host",
      children: [makeNode({ id: 3, simpleName: "Leaf" })],
    });
    const raw = sample(host, makeNode({ id: 4, simpleName: "Other" }));
    for (const children of [[leaf, other], [other], [{ ...leaf, isPresented: true }]]) {
      raw.pages = [{ ...parent, children }];
      expect(serializeTreeJson("snap", raw).pages).toEqual(raw.pages);
    }
    raw.pages = [parent];
    host.children?.push(makeNode({ id: 5, simpleName: "Back", actions: ["click"] }));
    const full = serializeTreeJson("snap", raw, { full: true });
    const incorrect = {
      ...serializeTreeJson("snap", raw),
      snapshotPath: "snapshot",
      pages: [leaf],
    };
    expect(() => checkSnapshotView(incorrect, "compact", full)).toThrow("Missing page @11");
    expect(serializeTreeJson("snap", raw).pages).toEqual(raw.pages);
  });

  it("ignores physicalButtonPress when summarizing containers and drops empty rootless pages", () => {
    const content: PageNode = { id: 12, rootId: 3, className: "Content", simpleName: "Content" };
    const container: PageNode = {
      id: 11,
      rootId: 2,
      className: "Host",
      simpleName: "Host",
      isContainer: true,
      children: [content],
    };
    const hiddenLeaf: PageNode = { id: 14, rootId: 4, className: "Hidden", simpleName: "Hidden" };
    const emptyRootless: PageNode = {
      id: 13,
      className: "RootlessEmpty",
      simpleName: "RootlessEmpty",
      children: [hiddenLeaf],
    };
    const visibleLeaf: PageNode = {
      id: 16,
      rootId: 5,
      className: "Visible",
      simpleName: "Visible",
    };
    const keptRootless: PageNode = {
      id: 15,
      className: "RootlessKept",
      simpleName: "RootlessKept",
      children: [visibleLeaf],
    };
    const raw = sample(
      makeNode({
        id: 2,
        simpleName: "Host",
        gesture: { priority: "default", tree: { kind: "physicalButtonPress" } },
        children: [makeNode({ id: 3, simpleName: "Content", actions: ["click"] })],
      }),
      makeNode({ id: 4, simpleName: "Hidden", visibility: { kind: "hidden" } }),
      makeNode({ id: 5, simpleName: "Visible", text: "Shown" }),
    );
    raw.pages = [container, emptyRootless, keptRootless];
    const full = serializeTreeJson("snap", raw, { full: true });
    const compact = { ...serializeTreeJson("snap", raw), snapshotPath: "snapshot" };
    expect(compact.pages).toEqual([content, keptRootless]);
    checkSnapshotView(compact, "compact", full);
    checkSnapshotView(parseYaml(serializeTreeYaml("snap", raw)), "compact", full);
    expect(() =>
      checkSnapshotView(
        { ...compact, pages: [content, emptyRootless, keptRootless] },
        "compact",
        full,
      ),
    ).toThrow("Unexpected empty page @13");
  });

  it("preserves independent state and gesture references without inventing actions", () => {
    const raw = sample(
      makeNode({ id: 2, simpleName: "Bar", text: "一季度", value: "40/100" }),
      makeNode({ id: 3, simpleName: "Switch", state: { enabled: true, checked: false } }),
      makeNode({ id: 4, simpleName: "Row", state: { enabled: true, selected: true } }),
      makeNode({ id: 5, simpleName: "Field", state: { enabled: true, focused: true } }),
      makeNode({
        id: 6,
        simpleName: "Binding",
        gesture: { priority: "default", tree: { kind: "tap", count: 2 } },
      }),
      makeNode({ id: 7, simpleName: "List", state: { enabled: true, scrollable: true } }),
      makeNode({
        id: 8,
        simpleName: "Compose.Button",
        origin: "compose",
        role: "Button",
        value: "on",
      }),
      makeNode({ id: 9, simpleName: "Item", role: "group", text: "same", value: "same" }),
    );
    expect(serializeTreeText("snap", raw)).toBe(`snapshotId: snap
tree:
Root @1
  Bar @2 value="40/100" "一季度"
  Switch @3 unchecked
  Row @4 selected
  Field @5 focused
  Binding @6
  List @7 scrollable
  Compose.Button @8 value="on"
  Item @9 role=group "same"
`);
  });
});

describe("compact input diff", () => {
  const tree = (...roots: RawNode[]): PixelTree => ({ screen: baseScreen, roots });
  const text = (id: number, text: string) => makeNode({ id, simpleName: "Text", text });
  const group = (id: number, ...children: RawNode[]) =>
    makeNode({ id, simpleName: "Row", role: "tab", children });
  const list = (...children: RawNode[]) =>
    makeNode({
      id: 50,
      simpleName: "List",
      testId: "cart",
      state: { enabled: true, scrollable: true },
      children,
    });

  it("marks only the root of a new branch and omits unchanged siblings", () => {
    const old = tree(group(1, text(2, "untouched")));
    const current = tree(group(1, text(2, "untouched"), group(3, text(4, "a\nb"), text(5, "ok"))));
    expect(diffLines(old, current)).toEqual([
      "Row @1",
      "  + Row @3 role=tab",
      '    Text @4 "a\\nb"',
      '    Text @5 "ok"',
    ]);
    expect(diffLines(current, old)).toEqual(["- @3"]);
  });

  it("keeps added siblings under their parent across an unrelated nested update", () => {
    const old = tree(group(1, group(2, text(3, "old"))));
    const current = tree(group(1, text(4, "first"), group(2, text(3, "updated")), text(5, "last")));
    expect(diffLines(old, current)).toEqual([
      "Row @1",
      '  + Text @4 "first"',
      '  + Text @5 "last"',
      '~ Text @3 "updated"',
    ]);
  });

  it("groups changes, including removals, by list and item without repeating other content", () => {
    const old = tree(list(group(62, text(64, "1"), text(65, "same")), group(71, text(72, "gone"))));
    const current = tree(list(group(62, text(64, "2"), text(65, "same"), text(66, "new"))));
    expect(diffLines(old, current)).toEqual([
      "List @50 id=cart",
      "  - @71",
      "  Row @62",
      '    ~ Text @64 "2"',
      '    + Text @66 "new"',
    ]);
    expect(diffLines(current, old)).toEqual([
      "List @50 id=cart",
      "  Row @62",
      "    - @66",
      '    ~ Text @64 "1"',
      "  + Row @71 role=tab",
      '    Text @72 "gone"',
    ]);
  });

  it("uses display membership and relative order, ignoring geometry and raw index shifts", () => {
    const first = text(1, "A");
    const second = text(2, "B");
    const third = text(3, "C");
    const initial = tree(list(first, second, third));
    const moved = { ...second, bounds: { ...second.bounds, y: 20 } };
    expect(diffLines(initial, tree(list(first, moved, third)))).toEqual([]);
    const off = {
      ...first,
      visibility: { kind: "offscreen" as const, direction: "above" as const },
    };
    expect(diffLines(initial, tree(list(off, moved, third, text(4, "D"))))).toEqual([
      "~ List @50 id=cart +1 above",
      "  - @1",
      '  + Text @4 "D"',
    ]);
    expect(diffLines(initial, tree(list(second, first, third)))).toEqual([
      "List @50 id=cart",
      "  ~ Text @2 index=0",
      "  ~ Text @1 index=1",
    ]);
  });

  it("reports clipping changes but ignores movement within the screen", () => {
    const button = (y: number) =>
      makeNode({
        id: 1,
        simpleName: "Button",
        actions: ["click"],
        bounds: { x: 0, y, width: 100, height: 100 },
      });
    const visible = tree(button(2300));
    const clipped = tree(button(2350));
    expect(diffLines(visible, clipped)).toEqual(["~ Button @1 clipped=bottom:50%"]);
    expect(diffLines(clipped, tree(button(2375)))).toEqual(["~ Button @1 clipped=bottom:25%"]);
    expect(diffLines(clipped, visible)).toEqual(["~ Button @1 clipped=null"]);
    expect(diffLines(visible, tree(button(2200)))).toEqual([]);
  });

  it("reports current offscreen totals and resets without listing offscreen children", () => {
    const below = (id: number): RawNode => ({
      ...text(id, "offscreen"),
      visibility: { kind: "offscreen", direction: "below" },
    });
    const empty = tree(list());
    const one = tree(list(below(1)));
    const two = tree(list(below(1), below(2)));
    expect(diffLines(empty, one)).toEqual(["~ List @50 id=cart +1 below"]);
    expect(diffLines(one, two)).toEqual(["~ List @50 id=cart +2 below"]);
    expect(diffLines(two, empty)).toEqual(["~ List @50 id=cart below=0"]);
  });

  it("keeps removed children under the original list when their item moves", () => {
    const other = (...children: RawNode[]) => ({ ...list(...children), id: 60, testId: "saved" });
    const old = tree(list(group(3, text(4, "A"), text(5, "B"))), other());
    const current = tree(list(), other(group(3)));
    expect(diffLines(old, current)).toEqual([
      "List @50 id=cart",
      "  Row @3",
      "    - @4",
      "    - @5",
      "List @60 id=saved",
      "  ~ Row @3 parent=@60 index=0",
    ]);
  });

  it("compares window origins by coordinate and reports removal", () => {
    const origin = (windowOrigin: { x: number; y: number }) => ({
      ...tree(),
      screen: { ...baseScreen, windowOrigin },
    });
    const old = origin({ x: 3, y: 5 });
    expect(diffLines(old, origin({ y: 5, x: 3 }))).toEqual([]);
    expect(diffLines(old, origin({ x: 3, y: 6 }))).toEqual(["~ screen windowOrigin=3,6"]);
    expect(diffLines(old, tree())).toEqual(["~ screen windowOrigin=null"]);
  });

  it("prints only changed properties and preserves cleared fields and negative state changes", () => {
    const control = makeNode({
      id: 12,
      simpleName: "Switch",
      testId: "notify",
      actions: ["click"],
      state: { enabled: true, checked: false },
    });
    const checked = { ...control, state: { enabled: true, checked: true } };
    expect(diffLines(tree(group(1, control)), tree(group(1, checked)))).toEqual([
      "~ Switch @12 id=notify checked",
    ]);
    const focused = { ...checked, text: "old", state: { ...checked.state, focused: true } };
    expect(diffLines(tree(focused), tree(control))).toEqual([
      "~ Switch @12 id=notify unchecked focused=false text=null",
    ]);
  });

  it("distinguishes page, screen, reparenting and visibility changes", () => {
    const label = text(4, "same");
    const old = tree(group(1, label), group(2));
    const current = tree(
      group(1),
      group(2, { ...label, visibility: { kind: "blocked", byId: 1, byName: "Row" } }),
    );
    current.pages = [{ id: 7, simpleName: "Sheet", className: "Sheet", rootId: 2 }];
    current.screen = { ...baseScreen, hasWindowFocus: false };
    expect(diffLines(old, current)).toEqual([
      "~ screen hasWindowFocus=false",
      "+ page Sheet @7 root=@2",
      "~ Text @4 blocked by @1 parent=@2 index=0",
    ]);
  });
});
