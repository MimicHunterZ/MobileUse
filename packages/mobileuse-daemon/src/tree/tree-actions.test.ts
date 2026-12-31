import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { actionTokens } from "./tree-actions.ts";

it("keeps action order, zero thresholds and stable parameter order across SDKs", () => {
  const node: RawNode = {
    id: 1,
    className: "Demo",
    simpleName: "Demo",
    origin: "swiftui",
    bounds: { x: 0, y: 0, width: 80, height: 40 },
    state: { enabled: true },
    actions: ["longPressDrag", "click", "drag", "longClick"],
    actionParams: {
      swipe: { direction: "left" },
      longClick: { minimumDurationMs: 0 },
      drag: { minimumDistance: 0, axis: "vertical" },
      longPressDrag: { minimumDistance: 12, minimumDurationMs: 250 },
    },
  };
  expect(actionTokens(node)).toEqual([
    "longPressDrag",
    "minimumDurationMs=250",
    "minimumDistance=12",
    "click",
    "drag",
    "axis=vertical",
    "minimumDistance=0",
    "longClick",
    "minimumDurationMs=0",
  ]);
  expect(actionTokens({ ...node, actionParams: { drag: {} } })).toEqual(node.actions);
});
