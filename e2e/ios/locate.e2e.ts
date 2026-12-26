import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, test } from "vitest";
import {
  checkedDiff,
  type Item,
  type Json,
  one,
  ref,
  run,
  type Session,
  saved,
  tagged,
  walk,
} from "./fixture.ts";
import { device, install } from "./host.ts";

// Prebuild and install SwiftPM hosts under hookTimeout so cold CI builds do not trip testTimeout.
beforeAll(() => {
  install(device, "LocateScene");
  install(device, "Locate");
});

function locate(s: Session, item: Item, ...options: string[]) {
  const result = s.query("locate", ref(item), ...options);
  assert.deepEqual(Object.keys(result).sort(), ["location", "ref"]);
  assert.equal(result.ref, ref(item));
  return result.location;
}

function sites(s: Session, capture: ReturnType<Session["capture"]>, text: string, axis: "x" | "y") {
  return capture.nodes
    .filter((n) => n.text === text)
    .sort((a, b) => a.bounds[axis] - b.bounds[axis])
    .map((n) => locate(s, n));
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
    const { nodes } = s.capture(false);
    const text = one(nodes.filter((n) => n.text === "Window content"));
    assert.deepEqual(locate(s, text), swiftUI("Locate", 68, 13, "Text"));
  });
});

test("keeps same-title buttons distinct across fresh queries", async () => {
  await run("Locate", ["-page", "buttons"], (s) => {
    const { nodes, tag } = s.capture(false);
    const disabled = tag("save");
    const enabled = one(nodes.filter((n) => n.role === "button" && n.state.enabled));
    assert(!disabled.state.enabled);
    assert.deepEqual(locate(s, disabled), swiftUI("SwiftUISample", 10, 13, "Button"));
    assert.deepEqual(locate(s, enabled), swiftUI("SwiftUISample", 13, 13, "Button"));
    assert.equal(s.capture(false).tag("save").id, disabled.id);
    assert.deepEqual(locate(s, disabled), swiftUI("SwiftUISample", 10, 13, "Button"));
  });
});

test("rejects a replaced SwiftUI branch and preserves the identities of reordered rows", async () => {
  await run("Locate", ["-page", "switch"], async (s) => {
    const before = s.capture(false);
    const caption = one(before.nodes.filter((n) => n.text === "Qualified builder"));
    assert.deepEqual(locate(s, caption), swiftUI("Locate", 27, 9, "Text"));
    const title = one(before.nodes.filter((n) => n.text === "Same"));
    const button = one(before.nodes.filter((n) => n.role === "button"));
    const rows = ({ nodes }: typeof before) =>
      nodes
        .filter((n) => n.text?.startsWith("Row "))
        .sort((a, b) => a.bounds.y - b.bounds.y)
        .map((n) => {
          assert.deepEqual(locate(s, n), swiftUI("Locate", 17, 17, "Text"));
          return n.text;
        });
    assert.deepEqual(rows(before), ["Row 1", "Row 2"]);
    assert.deepEqual(locate(s, title), swiftUI("Locate", 14, 17, "Text"));
    const first = one(before.nodes.filter((n) => n.text === "Row 1"));
    checkedDiff(s.query("tap", ref(button)), before.view);
    await sleep(500);
    assert.equal(s.mobileuse.error(3, "locate", ref(title), ...s.target).code, "NOT_HITTABLE");
    assert.equal(
      s.mobileuse.error(3, "tree", ref(title), "--format", "json", ...s.target).code,
      "NOT_HITTABLE",
    );
    const failure = s.mobileuse.error(3, "tap", ref(title), ...s.target);
    assert.equal(failure.code, "NOT_HITTABLE");
    assert.equal(failure.data.delivery, "not_sent");
    const after = s.capture(false);
    const moved = one(after.nodes.filter((n) => n.text === "Row 1"));
    assert(moved.id === first.id && moved.bounds.y > first.bounds.y);
    assert.notEqual(one(after.nodes.filter((n) => n.text === "Same")).id, title.id);
    assert.deepEqual(rows(after), ["Row 2", "Row 1"]);
    assert.deepEqual(
      locate(s, one(after.nodes.filter((n) => n.text === "Same"))),
      swiftUI("Locate", 12, 17, "Text"),
    );
  });
});

test("distinguishes nested expressions, duplicate text and lazy rows", async () => {
  await run("Locate", ["-page", "layout"], async (s) => {
    const before = s.capture(false);
    const { nodes, tag } = before;
    assert.deepEqual(sites(s, before, "Duplicate", "x"), [
      swiftUI("SwiftUILayout", 60, 17, "Text"),
      swiftUI("SwiftUILayout", 61, 17, "Text"),
    ]);
    assert.deepEqual(locate(s, tag("submit")), swiftUI("SwiftUILayout", 56, 13, "Button"));
    assert.deepEqual(
      locate(s, one(nodes.filter((n) => n.text === "Submit"))),
      swiftUI("SwiftUILayout", 57, 17, "Text"),
    );
    const first = one(nodes.filter((n) => n.text === "Row 0"));
    await s.advance(900);
    const after = s.capture(false);
    const rows = after.nodes.filter((n) => n.text === "Row 0");
    let expected: readonly [number, string];
    if (rows.length) {
      const cached = one(rows);
      assert.equal(cached.id, first.id);
      if (cached.visibility?.kind === "offscreen") {
        assert.equal(cached.visibility.direction, "above");
        expected = [3, "OFFSCREEN"];
      } else {
        assert.equal(cached.visibility?.kind, "hidden");
        expected = [6, "UNSUPPORTED"];
      }
    } else {
      assert(!after.nodes.some((n) => n.id === first.id));
      expected = [3, "NOT_HITTABLE"];
    }
    const rejected = s.mobileuse.error(expected[0], "tap", ref(first), ...s.target);
    assert.equal(rejected.code, expected[1]);
    assert.equal(rejected.data.delivery, "not_sent");
    assert.deepEqual(
      locate(s, one(after.nodes.filter((n) => n.text === "Row 10"))),
      swiftUI("SwiftUILayout", 83, 29, "Text"),
    );
  });
});

test("returns original Storyboard and XIB opening lines only for marked objects", async () => {
  await run("Locate", ["-page", "xml"], (s) => {
    const capture = s.capture(false);
    const invalid = one(capture.nodes.filter((n) => n.text === "Invalid"));
    assert.equal(locate(s, invalid).kind, "unavailable");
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
      const { tag } = s.capture(false);
      const site = locate(s, tag("save"), "--timeout", "30s");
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

test("tracks the owning button through label updates and rejects rebuilt controls", () =>
  run("Locate", ["-page", "identity"], (s) => {
    const match = one<Json>(s.query("find", "--id", "keyed").matches);
    const initial = s.query("tap", match.ref);
    assert.equal(initial.delivery, "sent");
    assert.equal(initial.ui.kind, "full");
    const second = s.query("tap", match.ref);
    assert.equal(second.delivery, "sent");
    function frame(view: Json) {
      const nodes = walk(saved(view).tree);
      return { view, nodes, tag: tagged(nodes) };
    }
    const first = frame(checkedDiff(second, initial.ui));
    assert.equal(ref(first.tag("keyed")), match.ref);
    const token = (frame: typeof first, name: string) =>
      one(frame.nodes.filter((n) => n.text?.startsWith(`${name}:`))).text.slice(name.length + 1);
    const label = (button: Item) => one(walk([button]).filter((n) => n.text === "Same"));
    const reject = (item: Item) => {
      const error = s.mobileuse.error(3, "tap", ref(item), ...s.target);
      assert.equal(error.code, "NOT_HITTABLE");
      assert.equal(error.data.delivery, "not_sent");
    };
    function tap(previous: typeof first, button: Item) {
      const result = s.query("tap", ref(button));
      assert.equal(result.delivery, "sent");
      return frame(checkedDiff(result, previous.view));
    }
    one(first.nodes.filter((n) => n.text === `Hit ${token(first, "keyed")}`));
    const stable = first.tag("stable");
    const moved = tap(first, first.tag("update"));
    assert.equal(token(moved, "stable"), token(first, "stable"));
    assert.equal(moved.tag("stable").id, stable.id);
    assert(moved.tag("stable").bounds.y > stable.bounds.y);
    assert.deepEqual(moved.view.changed[ref(stable)].bounds, moved.tag("stable").bounds);
    assert.notEqual(label(moved.tag("stable")).id, label(stable).id);
    reject(label(stable));
    const tapped = tap(moved, stable);
    const receipt = `Hit ${token(first, "stable")}`;
    one(tapped.nodes.filter((n) => n.text === receipt));

    const replaced = tap(tapped, first.tag("replace"));
    for (const key of ["branch", "keyed"]) {
      assert.notEqual(token(replaced, key), token(first, key));
      const original = first.tag(key);
      const replacement = replaced.tag(key);
      assert.equal(tapped.tag(key).id, original.id);
      assert.notEqual(replacement.id, original.id);
      assert(replaced.view.removed.includes(ref(original)));
      assert.equal(replaced.view.added[ref(replacement)].testId, key);
      reject(original);
    }
    const absent = tap(replaced, first.tag("toggle"));
    assert(!absent.nodes.some((n) => n.testId === "row"));
    const returned = tap(absent, first.tag("toggle"));
    assert.notEqual(token(returned, "row"), token(first, "row"));
    assert.notEqual(returned.tag("row").id, first.tag("row").id);
    reject(first.tag("row"));
    const verified = s.capture(false);
    one(verified.nodes.filter((n) => n.text === receipt));
    const current = tap(verified, returned.tag("row"));
    one(current.nodes.filter((n) => n.text === `Hit ${token(returned, "row")}`));
  }));

test("rejects ambiguous records in a static SwiftUI host without sending input", () =>
  run("Locate", ["-page", "identity"], (s) => {
    const before = s.capture(false);
    const after = s.capture(false);
    for (const key of ["stable", "keyed", "branch", "row"]) {
      assert.equal(after.tag(key).id, before.tag(key).id);
    }
    const currentIds = new Set(after.nodes.map((n) => n.id));
    const titles = new Set<string>();
    for (const candidate of before.nodes) {
      if (candidate.origin !== "swiftui" || currentIds.has(candidate.id)) continue;
      const texts = walk([candidate]).flatMap((n) => (n.text ? [n.text] : []));
      titles.add(one([...new Set(texts)]));
      assert.deepEqual(candidate.actions, []);
      const lookup = s.mobileuse.error(2, "tree", ref(candidate), "--format", "json", ...s.target);
      assert.equal(lookup.code, "AMBIGUOUS");
      const error = s.mobileuse.error(2, "tap", ref(candidate), ...s.target);
      assert.equal(error.code, "AMBIGUOUS");
      assert.equal(error.data.delivery, "not_sent");
    }
    assert.deepEqual(titles, new Set(["First", "Second"]));
  }));
