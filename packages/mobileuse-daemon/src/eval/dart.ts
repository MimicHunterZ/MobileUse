import type { ParsedDartSnippet } from "./dart-parser.ts";

export function formatDartSnippet(
  parsed: ParsedDartSnippet,
  nullBindings: readonly string[],
): string {
  const nullPart = nullBindings.map((name) => `final dynamic ${name} = null; `).join("");
  const body = parsed.isStatements ? `{ ${parsed.folded} }` : `=> (${parsed.folded})`;
  // Let Dart infer Future<void> for void expressions before passing the closure to the bridge.
  return `(() { ${nullPart}final muFn = () async ${body}; return muPin.prepare(muFn); })()`;
}
