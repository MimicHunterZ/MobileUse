import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type RawNode, RawNodeSchema, validateSchema } from "@mimichunterz/mobileuse-protocol";
import { describe, expect, it } from "vitest";
import { assertSnapshotIntegrity } from "./index.ts";

interface FlatFlutterRow extends Omit<RawNode, "children"> {
  parentId?: number;
}

interface FlutterSnapshotFixture {
  nested: RawNode[];
  flat: FlatFlutterRow[];
}

const fixturePath = resolve(
  import.meta.dirname,
  "../../../protocol/fixtures/flutter-snapshot.json",
);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as FlutterSnapshotFixture;

function reconstructFlatTree(rows: FlatFlutterRow[]): RawNode[] {
  const byId = new Map<number, RawNode>();
  const roots: RawNode[] = [];

  for (const row of rows) {
    expect("children" in row).toBe(false);
    expect(Number.isInteger(row.id) && row.id > 0).toBe(true);
    expect(byId.has(row.id)).toBe(false);
    const { parentId, ...rest } = row;
    const node: RawNode = { ...rest, children: [] };
    byId.set(row.id, node);

    if (parentId === undefined) {
      roots.push(node);
    } else {
      expect(Number.isInteger(parentId) && parentId > 0 && parentId < row.id).toBe(true);
      const parent = byId.get(parentId);
      expect(parent).toBeDefined();
      parent?.children?.push(node);
    }
  }

  return roots;
}

describe("flutter-snapshot protocol contract", () => {
  it("validates every nested fixture root against RawNodeSchema", () => {
    expect(fixture.nested.length).toBeGreaterThan(0);
    assertSnapshotIntegrity({ tree: fixture.nested });
    for (const root of fixture.nested) {
      const validation = validateSchema<RawNode>(RawNodeSchema, root);
      expect(validation).toEqual({ ok: true, value: root });
    }
  });

  it("validates flat rows and reconstructs an identical RawNode tree", () => {
    const reconstructed = reconstructFlatTree(fixture.flat);
    expect(reconstructed).toEqual(fixture.nested);
    for (const root of reconstructed) {
      const validation = validateSchema<RawNode>(RawNodeSchema, root);
      expect(validation).toEqual({ ok: true, value: root });
    }
  });
});
