import { afterAll, describe, expect, it } from "vitest";
import { findViolations, formatViolation } from "./check-capabilities.ts";
import { createParser } from "./native-parser.ts";

for (const language of ["kotlin", "swift", "dart"] as const) {
  const parser = await createParser(language);
  afterAll(() => parser.delete());
  const check = (code: string) =>
    findViolations(
      parser,
      `${language === "dart" ? "void" : language === "swift" ? "func" : "fun"} f(){\n${code}\n}`,
    );
  describe(language, () => {
    const cases = {
      kotlin: [
        'if(view.javaClass.simpleName == "CustomButton") { actions += CLICK }',
        'when (className) { "Button" -> add(NodeActionKind.CLICK) }',
        "if (view is Button || view is CustomButton) actions.add(CLICK)",
        'val checked = view.javaClass.simpleName == "Toggle"',
        'val checked: Boolean = view.javaClass.simpleName == "Toggle"',
        'state.checked = view.javaClass.name == "CheckedButton"',
        'val kind: String = view.javaClass.simpleName; if (kind == "Button") actions.add(CLICK)',
        'if (view.javaClass.simpleName != "Button") return else actions.add(CLICK)',
      ],
      swift: [
        'if String(describing: type(of: view)) == "Button" { actions.append(.click) }',
        'switch className { case "Toggle": state.checked = true; default: break }',
        "if view is UIButton { actions.append(.click) }",
        'let kind: String = String(describing: type(of: view)); if kind == "Button" { actions.append(.click) }',
        'let checked: Bool = className == "Toggle"',
        'if className != "Button" { return } else { actions.append(.click) }',
      ],
      dart: [
        "if (w.runtimeType.toString() == 'Button') add('click');",
        "if (w.runtimeType.toString() == 'Button') add(wire.NodeActionKind.click);",
        "if(widget.runtimeType.toString().contains('TextField')) actions.add('setText');",
        "final name = w.runtimeType.toString(); if(name == 'Toggle') state['checked'] = true;",
        "final String name = w.runtimeType.toString(); if(name == 'Toggle') state['checked'] = true;",
        "String name = w.runtimeType.toString(); if(name == 'Toggle') state['checked'] = true;",
        "late final String name = w.runtimeType.toString(); if (name == 'Toggle') state['checked'] = true;",
        "dynamic name = w.runtimeType.toString(); if (name == 'Toggle') state['checked'] = true;",
        'final bool checked = w.runtimeType.toString() == "Toggle";',
        "if (w.runtimeType.toString() != 'Button') { return; } else { actions.add('click'); }",
        "if(w is TextField) node['actions'].add('setText');",
        "switch(w.runtimeType){case TextField: actions.add('setText');}",
      ],
    };
    it.each(cases[language])("rejects %s", (code) => expect(check(code)).toEqual([2]));
    const allowed = {
      kotlin: [
        "if (view is Checkable) state.checked = view.isChecked",
        'if (view.javaClass.simpleName == "ComposeView") attachHost(view)',
        'if (view.isClickable) actions.add(CLICK) // if(className == "X") actions.add(CLICK)',
      ],
      swift: [
        'if String(describing: type(of: modifier)) == "_TraitWritingModifier<ZIndexTraitKey>" { readTrait() }',
        "if let control = view as? UIControl { if control.isUserInteractionEnabled { actions.append(.click) } }",
        "if view is UIControl, view.isEnabled { actions.append(.click) }",
        'if className == "Foo" { print("actions.append(.click)") }',
      ],
      dart: [
        "if (r is RenderEditable) { final actions = target['actions'] as List<String>; state['focused'] = r.hasFocus; if (!r.readOnly) actions.add('setText'); }",
        "if (w.runtimeType.toString() == 'Widget') node['label'] = 'Button';",
      ],
    };
    it.each(allowed[language])("allows %s", (code) => expect(check(code)).toEqual([]));
  });
}

describe("formatViolation", () => {
  it("includes platform-specific replacement guidance", () => {
    expect(formatViolation("Foo.kt", 12, "kotlin")).toContain(
      "Use View properties, AccessibilityNodeInfo, or Compose SemanticsPropertyKey instead.",
    );
    expect(formatViolation("Foo.swift", 8, "swift")).toContain(
      "Use UIControl, accessibilityTraits, or SwiftUI interaction traits instead.",
    );
    expect(formatViolation("foo.dart", 5, "dart")).toContain(
      "Use SemanticsData, RenderEditable, or RenderObject capabilities instead.",
    );
  });
});
