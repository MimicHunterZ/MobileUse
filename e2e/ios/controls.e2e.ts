import assert from "node:assert/strict";
import type { NodeState } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { node, one, ref, refreshed, run, walk } from "./fixture.ts";

test("UIKit actions, states, accessibility and lazy rows", () =>
  run("Demo", ["-scenario", "controls"], ({ capture, query, expand, tree }) => {
    const { yaml, full, view, tag, scale, nodes } = capture(true);
    assert(!(JSON.stringify(full) + yaml).includes("HiddenPhrase"));
    function check(name: string, actions: string[], states: Partial<NodeState> = {}) {
      const item = tag(name);
      assert.deepEqual(item.actions, actions);
      assert.partialDeepStrictEqual(item.state, states);
      if (["passive", "wrapper"].includes(name)) return;
      const row = one(yaml.split("\n").filter((line) => line.includes(` ${ref(item)} [`)));
      const flags = row.slice(row.indexOf("[") + 1, row.indexOf("]")).split(", ");
      for (const action of [
        "click",
        "longClick",
        "doubleClick",
        "swipe",
        "drag",
        "pinch",
        "rotate",
        "setText",
        "scroll",
      ])
        assert.equal(flags.includes(action), actions.includes(action), row);
      for (const [state, flag, value] of [
        ["enabled", "disabled", false],
        ["checked", "unchecked", false],
        ["checked", "checked", true],
        ["focused", "focused", true],
        ["selected", "selected", true],
      ] as const)
        assert.equal(flags.includes(flag), item.state[state] === value, row);
    }
    function search(names: string[], ...args: string[]) {
      const result = query("find", ...args);
      refreshed(view, result);
      assert.deepEqual(
        result.matches.map((m: { ref: string }) => m.ref),
        names.map((name) => ref(tag(name))),
      );
    }
    const { text, label, hint, value, state } = tag("title");
    assert.deepEqual(
      [text, label, hint, value, state],
      ["Invoices", "Invoice history", "Recent activity", "Two items", { enabled: true }],
    );
    assert(tag("save").text === "Save" && !("label" in tag("save")));
    search(["save"], "Save", "--exact");
    search(["title"], "Invoice history", "--exact", "--id", "title");
    search(["title"], "Two items", "--exact");
    check("save", []);
    for (const name of ["off", "on"]) {
      check(name, [], { enabled: name === "on", checked: name === "on" });
      assert.equal(tag(name).value, name);
      assert(walk([tag(name)]).every((n) => !n.actions.length));
    }
    check("product", ["click"], { selected: true });
    check("favorite", ["click"], { selected: false });
    check("wrapper", []);
    check("gesture", ["click", "longClick", "doubleClick", "swipe", "drag", "pinch", "rotate"]);
    assert.deepEqual(tag("gesture").actionParams, {
      longClick: { minimumDurationMs: 500 },
      swipe: { direction: "left" },
    });
    check("passive", []);
    assert.deepEqual(
      walk([tag("product")])
        .filter((n) => n.actions.includes("click"))
        .map((n) => n.testId),
      ["product", "favorite"],
    );
    assert(tag("field").hint === "Reference" && tag("field").text === "Draft");
    for (const name of ["field", "editor", "secure"])
      check(name, ["setText"], { enabled: true, focused: false });
    check("read-only", [], { enabled: true, focused: false });
    check("disabled", [], { enabled: false, focused: false });
    check("short", [], { scrollable: true });
    for (const name of ["scroll", "rows"]) check(name, ["scroll"], { scrollable: true });
    assert.equal(tag("mounted").origin, "uikit");
    assert(tag("painted").origin === "a11y" && tag("painted").source === "accessibilityElements");
    for (const name of ["group", "peer"])
      assert.equal(tag(name).source, "accessibilityElementAtIndex");
    assert.deepEqual(tag("group").children, [tag("nested")]);
    assert.deepEqual(
      tag("canvas").children?.map((n) => n.testId),
      ["mounted", "painted"],
    );
    function bounds(name: string, x: number, y: number, width: number, height: number) {
      assert.deepEqual(tag(name).bounds, {
        x: x * scale,
        y: y * scale,
        width: width * scale,
        height: height * scale,
      });
    }
    bounds("painted", 33, 342, 72, 20);
    for (const name of ["nested", "peer"]) bounds(name, 25, 496, 90, 24);
    check("unplaced", ["click"]);
    bounds("unplaced", 0, 0, 0, 0);
    assert.deepEqual(tag("unplaced").ios, { geometry: "unavailable" });
    assert.deepEqual(tag("unplaced").children, [tag("positioned")]);
    bounds("positioned", 40, 540, 60, 15);
    search(["unplaced"], "Unplaced action", "--exact");
    check("painted", ["click"], { selected: true });
    check("nested", ["click"], { enabled: false });
    check("peer", []);
    search(["painted"], "Painted action", "--exact");
    search(["painted"], "Open chart", "--exact", "--id", "painted");
    search(["nested", "peer"], "Same label", "--exact");
    expand(view, tag("group"));
    const created = Number(tag("rows").value);
    assert(created > 0 && created < 500 && !nodes.some((n) => n.testId === "row-499"));
    assert.equal(Number(node(tree(), "rows").value), created);
  }));
