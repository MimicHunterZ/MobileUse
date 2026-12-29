import assert from "node:assert/strict";
import { type Item, type Json, one, ref, tagged, walk } from "./nodes.ts";

// VStack lays out the disabled button above the enabled one. AttributeGraph
// visits these siblings in opposite orders on iOS 18.5 and 26.0.1.
export function swiftUISample(nodes: Item[]) {
  const contents = walk([one(nodes.filter((n) => n.simpleName === "SwiftUISample"))]);
  assert(contents.every((n) => n.origin === "swiftui"));
  const tag = tagged(contents);
  const heading = one(walk([tag("heading")]).filter((n) => n.text === "SwiftUI page"));
  assert.equal(heading.label, "Page heading");
  assert.equal(heading.simpleName, "Text");
  assert.equal(heading.ios.textSource, undefined);
  assert.equal(heading.visibility, undefined);
  const buttons = contents.filter((n) => n.actions.includes("click"));
  assert.equal(buttons.length, 2);
  const disabled = tag("save");
  assert.equal(one(buttons.filter((n) => !n.state.enabled)), disabled);
  const enabled = one(buttons.filter((n) => n.state.enabled));
  assert(heading.bounds.y < disabled.bounds.y && disabled.bounds.y < enabled.bounds.y);
  const labels = buttons.map((button) => {
    assert.equal(button.role, "button");
    assert.equal(button.testId, button === disabled ? "save" : undefined);
    assert.equal(button.ios.enabledSource, "actionEnvironment");
    assert.equal(button.visibility, undefined);
    const label = one(walk([button]).filter((n) => n.text === "Save"));
    assert.equal(label.simpleName, "Text");
    assert.equal(label.ios.textSource, "localizationKey");
    assert.equal(label.state.enabled, button.state.enabled);
    assert.equal(label.visibility, undefined);
    assert(label.bounds.width > 0 && label.bounds.height > 0);
    return label;
  });
  assert.equal(new Set([heading, ...buttons, ...labels].map(ref)).size, 5);
  return { heading, buttons, labels, disabled };
}

type Sample = ReturnType<typeof swiftUISample>;

export function swiftUIYaml({ buttons }: Sample, yaml: string) {
  for (const button of buttons) {
    const row = one(yaml.split("\n").filter((line) => line.includes(` ${ref(button)} [`)));
    assert(row.includes("click") && row.includes("disabled") !== button.state.enabled);
  }
}

export function swiftUIFind({ labels }: Sample, matches: Json[]) {
  assert.deepEqual(
    matches.map((m) => m.ref),
    labels.map(ref),
  );
  assert.deepEqual(
    matches.map((m) => m.disabled),
    labels.map((n) => (n.state.enabled ? undefined : true)),
  );
  assert(matches.every((m) => m.text === "Save" && m.className === "Text"));
}
