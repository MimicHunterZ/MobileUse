import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import {
  checkedDiff,
  dataFile,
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

beforeAll(() => {
  install(device, "Locate");
});

function frame(view: Json) {
  const nodes = walk(saved(view).tree);
  return { view, nodes, tag: tagged(nodes) };
}
type Frame = ReturnType<typeof frame>;
function token(state: Frame, name: string) {
  return one(state.nodes.filter((n) => n.text?.startsWith(`${name}:`))).text.slice(name.length + 1);
}

// Read the application callback independently of the CLI's one-frame observation.
// Waiting for an event must never issue a second tap.
function hits(s: Session) {
  const file = dataFile(device, s.bundle, `callbacks-${s.pid}`);
  rmSync(file, { force: true });
  const read = () => (existsSync(file) ? readFileSync(file, "utf8").split("、") : []);
  return {
    read,
    async expect(...tokens: string[]) {
      await expect.poll(read, { timeout: 3000, interval: 20 }).toEqual(tokens);
    },
  };
}

test("find keeps one owner across two taps with separate callbacks and a shared baseline", () =>
  run("Locate", ["-page", "identity"], async (s) => {
    const events = hits(s);
    const match = one<Json>(s.query("find", "--id", "keyed").matches);
    const initial = s.query("tap", match.ref);
    assert.equal(initial.delivery, "sent");
    assert.equal(initial.ui.kind, "full");
    const first = frame(initial.ui);
    const owner = token(first, "keyed");
    assert.equal(ref(first.tag("keyed")), match.ref);
    await events.expect(owner);
    const second = s.query("tap", match.ref);
    assert.equal(second.delivery, "sent");
    const next = frame(checkedDiff(second, initial.ui));
    assert.equal(ref(next.tag("keyed")), match.ref);
    assert.equal(token(next, "keyed"), owner);
    await events.expect(owner, owner);
    const verified = s.capture(false);
    one(verified.nodes.filter((n) => n.text === `Hit ${owner}`));
    assert.deepEqual(events.read(), [owner, owner]);
  }));

test("tracks the owning button through label updates and rejects rebuilt controls", () =>
  run("Locate", ["-page", "identity"], async (s) => {
    const events = hits(s);
    const first = frame(s.capture(false).view);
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
    await events.expect(token(first, "stable"));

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
    assert.deepEqual(events.read(), [token(first, "stable")]);
    tap(verified, returned.tag("row"));
    await events.expect(token(first, "stable"), token(returned, "row"));
    const current = s.capture(false);
    one(current.nodes.filter((n) => n.text === `Hit ${token(returned, "row")}`));
  }));

test("rejects ambiguous records in a static SwiftUI host without sending input", () =>
  run("Locate", ["-page", "identity"], (s) => {
    const events = hits(s);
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
    assert.deepEqual(events.read(), []);
  }));
