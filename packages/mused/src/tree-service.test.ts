import type { PageNode, RawNode, UiGetTreeResult } from "@mimichunterz/mobileuse-protocol";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  serializeTreeJson,
  serializeTreeText,
  serializeTreeYaml,
  subtree,
} from "./tree-service.ts";

const baseScreen = {
  width: 1080,
  height: 2400,
  unit: "px" as const,
  scale: 2.625,
  rotation: 0 as const,
};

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
  it("produces valid YAML 1.2 without coordinates or app header and preserves hierarchy (no single-text hoisting)", () => {
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const local = serializeTreeJson("snap_overflow", subtree(raw, 2), { explicitRoot: true });
    expect(local.tree).toEqual([{ ...outside, children: [visible] }]);
  });

  it("safely escapes special YAML characters and truncates strings > 160 chars", () => {
    const longText = "A".repeat(200);
    const raw: UiGetTreeResult = {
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

    const json = serializeTreeJson("snap_01", raw);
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
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
    const parsed = parseYaml(yaml) as Record<string, unknown>;
    expect(parsed.snapshotId).toBe("snap_07");
    expect(yaml).toContain("MainActivity @10 [root=@1]:");
    expect(yaml).toContain("HomeFragment @11 [root=@2]");
    // FrameLayout @2 is referenced by HomeFragment.rootId, so it must NOT be folded away
    expect(yaml).toContain("FrameLayout @2:");
    const json = serializeTreeJson("snap_07", raw);
    expect(json.pages).toEqual(raw.pages);

    const local = subtree(raw, 10);
    const options = { explicitRoot: true };
    const localYaml = serializeTreeYaml("snap_07", local, options);
    expect(localYaml).toContain("FrameLayout @2:");
    expect(parseYaml(localYaml)).not.toHaveProperty("pages");
    const localJson = serializeTreeJson("snap_07", local, options);
    expect(localJson.tree).toEqual(json.tree);
    expect(localJson).not.toHaveProperty("pages");
  });

  it("keeps provider mount points on origin transition while folding same-origin pure layout nodes", () => {
    const raw: UiGetTreeResult = {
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
    const raw: UiGetTreeResult = {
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
  function sample(...children: RawNode[]): UiGetTreeResult {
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
          makeNode({ id: 40, simpleName: "Group", role: "group", children: [card(20, 100)] }),
        ),
      ),
    ).not.toContain("Card @");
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
    const part = serializeTreeText("snap", subtree(raw, 2), { explicitRoot: true });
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
    expect(serializeTreeText("snap", subtree(raw, 2), { explicitRoot: true })).toContain(
      "Control @2 blocked? by @8",
    );
    expect(serializeTreeText("snap", raw, { full: true })).toContain("Overlay @8 hidden");
    expect(
      serializeTreeText("snap", sample(blocked(2, 8), blocked(3, 9), blocked(4, 8))),
    ).toContain(
      "Control @2 blocked? by @8\n  Control @3 blocked by @9\n  Control @4 blocked by @8",
    );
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
        ext: { gesture: { priority: "default", tree: { kind: "tap", count: 2 } } },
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
  Binding @6 gesture=tap
  List @7 scrollable
  Compose.Button @8 value="on"
  Item @9 role=group "same"
`);
  });
});
