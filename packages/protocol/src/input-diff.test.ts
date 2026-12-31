import { expect, it } from "vitest";
import { DaemonMethod, type JsonValue, matchesDaemonResult } from "./index.ts";

function accepts(
  added: Record<string, JsonValue>,
  changed: Record<string, JsonValue>,
  removed: string[] = [],
) {
  const point = { x: 12, y: 34 };
  return matchesDaemonResult(
    DaemonMethod.INPUT,
    { action: "tap", target: point, app: "demo", format: "json", deadlineMs: 1000 },
    {
      deviceId: "device",
      via: "adb",
      point,
      delivery: "sent",
      ui: {
        kind: "diff",
        snapshotId: "current",
        snapshotPath: "current.json",
        baseSnapshotId: "base",
        added,
        changed,
        removed,
      },
    },
  );
}

it("follows parent changes across added and changed rows and stops at unchanged ancestors", () => {
  const page = { kind: "page", index: 0, className: "Page", simpleName: "Page", parent: "@4" };
  const added = { "@3": page };
  const siblings = { "@1": { parent: "@3" }, "@2": { parent: "@3" } };
  expect(accepts(added, siblings)).toBe(true);
  expect(accepts(added, siblings, ["@4"])).toBe(false);
  expect(accepts(added, { ...siblings, "@4": { parent: "@3" } })).toBe(false);
  expect(accepts(added, { ...siblings, "@4": { parent: null } })).toBe(true);
  expect(accepts(added, { ...siblings, "@3": { index: 0 } })).toBe(false);
  expect(accepts(added, siblings, ["@5", "@5"])).toBe(false);
});

it("checks an entire deep parent chain including fields on a previously reached ancestor", () => {
  const changed: Record<string, JsonValue> = {};
  for (let id = 1; id <= 5000; id++) changed[`@${id}`] = { parent: `@${id + 1}` };
  expect(accepts({}, changed)).toBe(true);
  changed["@5001"] = { parent: "@2500" };
  expect(accepts({}, changed)).toBe(false);
  changed["@5001"] = { touch: { blockerIds: [Number.MAX_SAFE_INTEGER + 1] } };
  expect(accepts({}, changed)).toBe(false);
});
