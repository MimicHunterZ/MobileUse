import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { type Item, type Json, one, ref, run, type Session } from "./fixture.ts";

function locate(s: Session, view: Json, item: Item) {
  const result = s.query("locate", ref(item));
  assert.equal(result.snapshotId, view.snapshotId);
  assert.equal(result.ref, ref(item));
  return result.location;
}

function sites(s: Session, capture: ReturnType<Session["capture"]>, text: string, axis: "x" | "y") {
  return capture.nodes
    .filter((n) => n.text === text)
    .sort((a, b) => a.bounds[axis] - b.bounds[axis])
    .map((n) => locate(s, capture.view, n));
}

function swiftUI(name: string, line: number, column: number, call: string) {
  return {
    kind: "swiftUI",
    resolution: "snapshot",
    calls: [{ file: `Sources/Host/${name}.swift`, line, column, call }],
  };
}

test("locates a view declared directly in a WindowGroup", async () => {
  await run("LocateScene", [], (s) => {
    const { view, nodes } = s.capture(false);
    const text = one(nodes.filter((n) => n.text === "Window content"));
    assert.deepEqual(locate(s, view, text), swiftUI("Locate", 67, 13, "Text"));
  });
});

test("separates same-title buttons and invalidates old references on refresh", async () => {
  await run("Locate", ["-page", "buttons"], (s) => {
    const { view, nodes, tag } = s.capture(false);
    const disabled = tag("save");
    const enabled = one(nodes.filter((n) => n.role === "button" && n.state.enabled));
    assert(!disabled.state.enabled);
    assert.deepEqual(locate(s, view, disabled), swiftUI("SwiftUISample", 10, 13, "Button"));
    assert.deepEqual(locate(s, view, enabled), swiftUI("SwiftUISample", 13, 13, "Button"));
    s.tree();
    assert.equal(s.muse.error(3, "locate", ref(disabled), ...s.target).code, "STALE_REF");
  });
});

test("keeps a frozen source across a tap then follows the new branch and row order", async () => {
  await run("Locate", ["-page", "switch"], async (s) => {
    const before = s.capture(false);
    const caption = one(before.nodes.filter((n) => n.text === "Qualified builder"));
    assert.deepEqual(locate(s, before.view, caption), swiftUI("Locate", 27, 9, "Text"));
    const title = one(before.nodes.filter((n) => n.text === "Same"));
    const button = one(before.nodes.filter((n) => n.role === "button"));
    const rows = ({ nodes, view }: typeof before) =>
      nodes
        .filter((n) => n.text?.startsWith("Row "))
        .sort((a, b) => a.bounds.y - b.bounds.y)
        .map((n) => {
          assert.deepEqual(locate(s, view, n), swiftUI("Locate", 17, 17, "Text"));
          return n.text;
        });
    assert.deepEqual(rows(before), ["Row 1", "Row 2"]);
    s.query("tap", ref(button));
    await sleep(500);
    assert.deepEqual(locate(s, before.view, title), swiftUI("Locate", 14, 17, "Text"));
    const after = s.capture(false);
    assert.deepEqual(rows(after), ["Row 2", "Row 1"]);
    assert.deepEqual(
      locate(s, after.view, one(after.nodes.filter((n) => n.text === "Same"))),
      swiftUI("Locate", 12, 17, "Text"),
    );
  });
});

test("distinguishes nested expressions, duplicate text and lazy rows", async () => {
  await run("Locate", ["-page", "layout"], async (s) => {
    const before = s.capture(false);
    const { view, nodes, tag } = before;
    assert.deepEqual(sites(s, before, "Duplicate", "x"), [
      swiftUI("SwiftUILayout", 60, 17, "Text"),
      swiftUI("SwiftUILayout", 61, 17, "Text"),
    ]);
    assert.deepEqual(locate(s, view, tag("submit")), swiftUI("SwiftUILayout", 56, 13, "Button"));
    assert.deepEqual(
      locate(s, view, one(nodes.filter((n) => n.text === "Submit"))),
      swiftUI("SwiftUILayout", 57, 17, "Text"),
    );
    await s.advance(900);
    const after = s.capture(false);
    assert.deepEqual(
      locate(s, after.view, one(after.nodes.filter((n) => n.text === "Row 10"))),
      swiftUI("SwiftUILayout", 83, 29, "Text"),
    );
  });
});

test("returns original Storyboard and XIB opening lines only for marked objects", async () => {
  await run("Locate", ["-page", "xml"], (s) => {
    const capture = s.capture(false);
    const invalid = one(capture.nodes.filter((n) => n.text === "Invalid"));
    assert.equal(locate(s, capture.view, invalid).kind, "unavailable");
    const ib = (sourcePath: string, line: number, objectId: string) => ({
      kind: "interfaceBuilder",
      resolution: "live",
      sourcePath,
      line,
      objectId,
    });
    assert.deepEqual(sites(s, capture, "Save", "y"), [
      ib("Locate/Main.storyboard", 12, "Zz1-ZZ-z01"),
      ib("Locate/Main.storyboard", 19, "Zz2-ZZ-z02"),
    ]);
    const labels = sites(s, capture, "Same", "y");
    assert.equal(labels.pop()?.kind, "unavailable");
    const card = [ib("Locate/Card.xib", 11, "ab1-2c-de3"), ib("Locate/Card.xib", 14, "ab2-2c-de4")];
    assert.deepEqual(labels, [...card, ...card]);
  });
});

test("symbolicates the UIKit constructor, not the later title setter", async () => {
  const key = "SIMCTL_CHILD_MOBILEUSE_RECORD_CREATION";
  const previous = process.env[key];
  process.env[key] = "1";
  try {
    await run("Locate", ["-page", "creation"], (s) => {
      const { view, tag } = s.capture(false);
      const site = locate(s, view, tag("save"));
      assert.equal(site.kind, "uiKit", JSON.stringify(site));
      assert.equal(site.resolution, "live");
      assert(
        site.calls[0].sourcePath.endsWith("/Host.swift") && site.calls[0].line === 27,
        JSON.stringify(site),
      );
    });
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
