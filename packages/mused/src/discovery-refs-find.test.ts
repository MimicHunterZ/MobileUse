import type { RawNode, UiGetTreeResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it } from "vitest";
import { parseDeviceLines, TrackDevicesParser } from "./adb-backend.ts";
import { findNodes } from "./find.ts";
import { RefSpace } from "./ref-space.ts";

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

describe("RefSpace", () => {
  const owner = {};

  it("numbers snapshots globally without reuse and rejects refs from older snapshots", () => {
    const space = new RefSpace();
    expect(codeOf(() => space.toLocal(owner, 1))).toBe("STALE_REF");

    space.begin(owner);
    const first = space.globalize(sampleTree());
    expect(first.roots[0]?.id).toBe(1);
    expect(space.toLocal(owner, 3)).toBe(3);

    space.begin(owner);
    const second = space.globalize(sampleTree());
    expect(second.roots[0]?.id).toBe(4);
    const blocked = second.roots[0]?.children?.[1]?.visibility;
    expect(blocked).toEqual({ kind: "blocked", byId: 5, byName: "Button", inferred: true });

    expect(codeOf(() => space.toLocal(owner, 3))).toBe("STALE_REF");
    expect(space.toLocal(owner, 5)).toBe(2);
    expect(codeOf(() => space.toLocal(owner, 7))).toBe("NOT_FOUND");
  });

  it("extends the current range when a continued snapshot sees new local ids", () => {
    const space = new RefSpace();
    space.begin(owner);
    space.globalize(sampleTree());
    space.globalize({ screen, roots: [node(9)] });
    expect(space.toLocal(owner, 9)).toBe(9);
    space.begin(owner);
    expect(space.globalize({ screen, roots: [node(1)] }).roots[0]?.id).toBe(10);
  });

  it("treats a different connection (App restart) as stale but keeps counting", () => {
    const space = new RefSpace();
    space.begin(owner);
    space.globalize(sampleTree());
    const restarted = {};
    expect(space.hasSnapshot(restarted)).toBe(false);
    expect(codeOf(() => space.toLocal(restarted, 1))).toBe("STALE_REF");
    space.begin(restarted);
    expect(space.globalize(sampleTree()).roots[0]?.id).toBe(4);
  });
});

describe("findNodes", () => {
  const tree: UiGetTreeResult = {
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
  };

  it("matches text across text/hint/label/value case-insensitively and reports fields", () => {
    expect(findNodes(tree, { text: "search" }).map((m) => m.ref)).toEqual(["@3", "@4"]);
    expect(findNodes(tree, { text: "返回" })).toEqual([
      {
        ref: "@2",
        className: "ImageButton",
        label: "返回",
        testId: "back_btn",
        actions: ["click"],
        parent: "@1",
      },
    ]);
    const offscreen = findNodes(tree, { text: "results" })[0];
    expect(offscreen?.disabled).toBe(true);
    expect(offscreen?.visibility).toBe("offscreen(below)");
  });

  it("supports --exact, --class (simple or full name) and --id with AND semantics", () => {
    expect(findNodes(tree, { text: "search", exact: true })).toEqual([]);
    expect(findNodes(tree, { text: "Search", exact: true }).map((m) => m.ref)).toEqual(["@3"]);
    expect(findNodes(tree, { className: "android.widget.EditText" }).map((m) => m.ref)).toEqual([
      "@3",
    ]);
    expect(findNodes(tree, { className: "TextView", text: "search" }).map((m) => m.ref)).toEqual([
      "@4",
    ]);
    expect(findNodes(tree, { testId: "back_btn" }).map((m) => m.ref)).toEqual(["@2"]);
    expect(findNodes(tree, { testId: "back" })).toEqual([]);
  });
});

describe("adb track-devices parsing", () => {
  it("splits length-prefixed frames across chunk boundaries", () => {
    const payloads: string[] = [];
    const parser = new TrackDevicesParser((p) => payloads.push(p));
    const body = "emulator-5554\tdevice product:sdk model:Pixel_8 device:emu\n";
    const frame = `${Buffer.byteLength(body).toString(16).padStart(4, "0")}${body}`;
    parser.push(Buffer.from(frame.slice(0, 7)));
    parser.push(Buffer.from(`${frame.slice(7)}0000`));
    expect(payloads).toEqual([body, ""]);
    expect(parseDeviceLines(payloads[0] ?? "")).toEqual([
      { id: "emulator-5554", platform: "android", model: "Pixel 8", state: "online" },
    ]);
    expect(parseDeviceLines("")).toEqual([]);
  });

  it("maps device states", () => {
    expect(parseDeviceLines("a\tunauthorized\nb\toffline\n").map((d) => d.state)).toEqual([
      "unauthorized",
      "offline",
    ]);
  });
});
