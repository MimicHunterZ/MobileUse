import { afterAll, describe, expect, it } from "vitest";
import { findViolations } from "./check-capabilities.ts";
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
        'state.checked = view.javaClass.name == "CheckedButton"',
      ],
      swift: [
        'if String(describing: type(of: view)) == "Button" { actions.append(.click) }',
        'switch className { case "Toggle": state.checked = true; default: break }',
        "if view is UIButton { actions.append(.click) }",
      ],
      dart: [
        "if (w.runtimeType.toString() == 'Button') add('click');",
        "if(widget.runtimeType.toString().contains('TextField')) actions.add('setText');",
        "final name = w.runtimeType.toString(); if(name == 'Toggle') state['checked'] = true;",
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
