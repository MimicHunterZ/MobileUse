import type { RawNode, UiGetTreeResult } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { RefSpace } from "./ref-space.ts";

function tree(...roots: RawNode[]): UiGetTreeResult {
  return { screen: { width: 4, height: 4, unit: "px", scale: 1, rotation: 0 }, roots };
}

function node(id: number, extra?: Partial<RawNode>): RawNode {
  return {
    id,
    className: "Host",
    simpleName: "Host",
    origin: "view",
    bounds: { x: 0, y: 0, width: 2, height: 2 },
    state: { enabled: true },
    actions: [],
    ...extra,
  };
}

it("reserves related ids without publishing a target until the node itself is committed", () => {
  const refs = new RefSpace();
  const owner = {};
  const blocked = tree(node(40, { touch: { blockerIds: [20] } }));
  const first = refs.freeze(owner, blocked, []);
  expect(first.raw.roots[0]?.touch?.blockerIds).toEqual([2]);
  first.commit();
  expect(() => refs.localId(owner, 2)).toThrow(/does not belong/);
  expect(() => refs.freeze(owner, blocked, [20])).toThrow(/could not be confirmed/);

  const staged = refs.freeze(owner, tree(node(20, { flutter: {} })), [20]);
  expect(staged.raw.roots[0]?.id).toBe(2);
  expect(refs.isFlutter(owner, 2)).toBe(false);
  expect(() => refs.localId(owner, 2)).toThrow(/does not belong/);
  staged.commit();
  expect(refs.localId(owner, 2)).toBe(20);
  expect(refs.isFlutter(owner, 2)).toBe(true);
});

it("keeps Flutter evidence for an existing binding through repeated and overlapping reads", () => {
  const refs = new RefSpace();
  const owner = {};
  refs.freeze(owner, tree(node(10)), []).commit();
  const previous = refs.freeze(owner, tree(node(10)), []);
  const mixed = tree(node(10, { origin: "flutter" }), node(10));
  expect(() => refs.freeze(owner, mixed, [10])).toThrow(/Multiple current/);
  expect(refs.isFlutter(owner, 1)).toBe(false);
  refs.freeze(owner, mixed, []).commit();
  previous.commit();
  expect(refs.isFlutter(owner, 1)).toBe(true);
  refs.invalidate(owner);
  expect(refs.isFlutter(owner, 1)).toBe(false);
});
