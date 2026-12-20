import assert from "node:assert/strict";
import { test } from "vitest";
import { type Item, type Json, one, ref, refreshed, run, walk } from "./fixture.ts";

test("UIKit hit testing and SwiftUI partial occlusion", () =>
  run("Occlusion", [], async ({ advance, capture, query, expand }) => {
    for (const step of ["initial", "modal", "restored"]) {
      if (step !== "initial") await advance(500);
      const { view, yaml, nodes, scale, tag } = capture(step === "initial", "occlusion", step);
      assert.doesNotMatch(
        yaml.replace(/^snapshotPath: .*$/m, ""),
        /bounds|tested|remaining|occlusion/,
      );
      const byId = (id: number) => one(nodes.filter((n) => n.id === id));
      const text = (value: string) => one(nodes.filter((n) => n.text === value));
      if (!yaml)
        for (const n of walk(view.tree)) assert.deepEqual(n.occlusion, byId(n.id).occlusion);
      const evidence = (n: Item) => n.occlusion;
      function check(
        n: Item,
        source: string,
        names: (string | undefined)[],
        remaining: [number, number, number, number][],
      ) {
        const ext = evidence(n);
        assert.equal(ext.coverage, remaining.length ? "partial" : "full");
        assert.deepEqual(
          new Set(ext.blockers.map((b: Json) => byId(b.byId).testId)),
          new Set(names),
        );
        assert(ext.blockers.every((b: Json) => b.source === source));
        assert.deepEqual(
          ext.remaining,
          remaining.map(([x, y, w, h]) => ({
            x: ext.tested.x + x * scale,
            y: ext.tested.y + y * scale,
            width: w * scale,
            height: h * scale,
          })),
        );
      }
      for (const n of nodes) {
        const ext = evidence(n);
        if (!ext) {
          assert.notEqual(n.visibility?.kind, "blocked");
          continue;
        }
        for (const b of ext.blockers)
          assert(b.inferred && byId(b.byId).simpleName === b.byName && b.byId !== n.id);
        if (ext.remaining.length) assert(!n.visibility && ext.coverage === "partial");
        else {
          const { byId, byName } = ext.blockers[0];
          assert.deepEqual(n.visibility, { kind: "blocked", byId, byName, inferred: true });
        }
      }
      for (const name of [
        "save",
        "base",
        "lower",
        "through",
        "pass",
        "center",
        "thin",
        "union",
        "hole",
        "clipped",
      ])
        assert.deepEqual(tag(name).actions, ["click"]);
      if (step === "modal") {
        for (const name of ["save", "center", "base", "input", "delayed", "inner"])
          check(tag(name), "windowHitTest", ["modal"], []);
      } else {
        assert.deepEqual(tag("save").bounds, {
          x: 72 * scale,
          y: 88 * scale,
          width: 240 * scale,
          height: 40 * scale,
        });
        const middle: [number, number, number, number][] = [
          [0, 0, 80, 40],
          [160, 0, 80, 40],
        ];
        check(tag("save"), "windowHitTest", ["clear"], middle);
        assert(!tag("clear").actions.length);
        for (const [lower, upper] of Object.entries({
          base: "top",
          lower: "raised",
          narrow: "front",
          clipped: "mask",
        }))
          check(tag(lower), "swiftuiStack", [upper], []);
        for (const name of ["delayed", "inner"]) {
          const button = tag(name),
            ext = evidence(button);
          assert.deepEqual(button.actions, ["click"]);
          assert(ext.coverage === "full" && !ext.remaining.length);
          if (ext.blockers[0].source === "windowHitTest") {
            assert(
              ext.blockers.every(
                (b: Json) => b.source === "windowHitTest" && byId(b.byId).origin === "uikit",
              ),
            );
            assert(
              ext.blockers.some(
                (b: Json) =>
                  JSON.stringify(byId(b.byId).bounds) === JSON.stringify(tag("cover").bounds),
              ),
            );
          } else check(button, "swiftuiStack", ["cover"], []);
        }
        check(tag("center"), "swiftuiStack", ["middle"], middle);
        const edge = one(
          nodes.filter((n) => n.actions.includes("click") && walk([n]).includes(text("Edge"))),
        );
        check(edge, "swiftuiStack", [undefined], [[0, 0, 168, 40]]);
        assert(walk([byId(evidence(edge).blockers[0].byId)]).includes(text("Side")));
        check(
          tag("thin"),
          "swiftuiStack",
          ["strip"],
          [
            [0, 0, 6, 40],
            [234, 0, 6, 40],
          ],
        );
        check(tag("union"), "swiftuiStack", [undefined], []);
        check(tag("hole"), "swiftuiStack", [undefined], [[60, 10, 120, 20]]);
        for (const [name, labels] of Object.entries({
          union: ["Left", "Right"],
          hole: ["North", "West", "East", "South"],
        })) {
          const blockers = evidence(tag(name)).blockers;
          assert.equal(blockers.length, labels.length);
          assert.deepEqual(
            new Set(
              blockers.flatMap((b: Json) =>
                walk([byId(b.byId)])
                  .map((n) => n.text)
                  .filter(Boolean),
              ),
            ),
            new Set(labels),
          );
        }
        assert.equal(tag("narrow").bounds.width, 240 * scale);
        assert.equal(evidence(tag("narrow")).tested.width, 60 * scale);
        assert(text("Narrow").bounds.width < 60 * scale);
        assert.equal(evidence(tag("clipped")).tested.width, 120 * scale);
        assert.equal(tag("through").ios.allowsHitTesting, false);
        assert(!evidence(tag("pass")) && !evidence(tag("through")));
        assert(text("Search here").ios.placeholder && !evidence(text("Search here")));
        check(text("Behind"), "swiftuiStack", ["input"], []);
        if (yaml) {
          const row = (key: string) =>
            one(yaml.split("\n").filter((l) => l.includes(`id="${key}"`)));
          assert(row("base").includes(`click, blocked? by ${ref(tag("top"))}`));
          assert(!row("center").includes("blocked"));
        }
      }
      const result = query("find", "--id", "center");
      refreshed(view, result);
      assert.equal(one<Json>(result.matches).ref, ref(tag("center")));
      expand(view, tag("center"));
      expand(view, byId(evidence(tag("center")).blockers[0].byId));
    }
  }));
