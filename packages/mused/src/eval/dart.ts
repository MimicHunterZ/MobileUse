import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipNestedBlockComment } from "./comments.ts";

export interface PreparedDartSnippet {
  readonly folded: string;
  readonly isStatements: boolean;
  readonly expression: string;
}

const BLOCK_STATEMENT_START_RE = /^(?:if|for|while|try)\b/;

function skipLineComment(code: string, start: number): number {
  let i = start;
  while (i < code.length && code[i] !== "\n" && code[i] !== "\r") i += 1;
  return i;
}

function skipLeadingTrivia(code: string, start: number): number {
  let i = start;
  while (i < code.length) {
    if (/\s/.test(code[i] ?? "")) {
      i += 1;
      continue;
    }
    if (code[i] === "/" && code[i + 1] === "/") {
      i = skipLineComment(code, i + 2);
      continue;
    }
    if (code[i] === "/" && code[i + 1] === "*") {
      i = skipNestedBlockComment(code, i + 2, "Dart");
      continue;
    }
    break;
  }
  return i;
}

function escapeRawCharForDoubleQuoted(ch: string): string {
  switch (ch) {
    case "\\":
      return "\\\\";
    case '"':
      return '\\"';
    case "$":
      return "\\$";
    case "\n":
      return "\\n";
    case "\r":
      return "\\r";
    default:
      return ch;
  }
}

function escapeMultilineNonRaw(content: string, quote: string): string {
  let out = "";
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charAt(i);
    if (ch === "\\" && i + 1 < content.length) {
      out += ch + content.charAt(i + 1);
      i += 1;
      continue;
    }
    if (ch === "\r") {
      if (content[i + 1] === "\n") i += 1;
      out += "\\n";
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === quote) {
      out += `\\${quote}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function foldTripleQuoted(
  code: string,
  start: number,
  quote: string,
  isRaw: boolean,
): { text: string; next: number } {
  const closing = quote.repeat(3);
  let i = start + (isRaw ? 4 : 3);
  // Dart strips an immediately following newline in multiline string literals.
  if (code[i] === "\r" && code[i + 1] === "\n") i += 2;
  else if (code[i] === "\n") i += 1;

  const contentStart = i;
  while (i < code.length) {
    if (!isRaw && code[i] === "\\") {
      i += 2;
      continue;
    }
    if (code.startsWith(closing, i)) {
      const content = code.slice(contentStart, i);
      const next = i + 3;
      if (isRaw) {
        let escaped = '"';
        for (const ch of content) escaped += escapeRawCharForDoubleQuoted(ch);
        escaped += '"';
        return { text: escaped, next };
      }
      return { text: `${quote}${escapeMultilineNonRaw(content, quote)}${quote}`, next };
    }
    i += 1;
  }
  throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart multiline string literal");
}

function scanSingleLineString(
  code: string,
  start: number,
  quote: string,
  isRaw: boolean,
): { text: string; next: number } {
  let i = start + (isRaw ? 2 : 1);
  let braceDepth = 0;
  while (i < code.length) {
    const ch = code.charAt(i);
    if (!isRaw && ch === "\\") {
      i += 2;
      continue;
    }
    if (!isRaw && ch === "$" && code[i + 1] === "{") {
      braceDepth += 1;
      i += 2;
      continue;
    }
    if (braceDepth > 0) {
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth -= 1;
      i += 1;
      continue;
    }
    if (ch === quote) {
      return { text: code.slice(start, i + 1), next: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string literal");
    }
    i += 1;
  }
  throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string literal");
}

export function foldDartSingleLine(code: string): {
  folded: string;
  hasTopLevelSemicolon: boolean;
} {
  let out = "";
  let i = 0;
  let depth = 0;
  let hasTopLevelSemicolon = false;

  while (i < code.length) {
    const ch = code.charAt(i);
    const next = code[i + 1];

    if (ch === "/" && next === "/") {
      i = skipLineComment(code, i + 2);
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      i = skipNestedBlockComment(code, i + 2, "Dart");
      out += " ";
      continue;
    }

    const isRawString =
      ch === "r" &&
      (next === "'" || next === '"') &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1] ?? ""));
    if (isRawString && (next === "'" || next === '"')) {
      const quote = next;
      if (code[i + 2] === quote && code[i + 3] === quote) {
        const res = foldTripleQuoted(code, i, quote, true);
        out += res.text;
        i = res.next;
      } else {
        const res = scanSingleLineString(code, i, quote, true);
        out += res.text;
        i = res.next;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      if (next === ch && code[i + 2] === ch) {
        const res = foldTripleQuoted(code, i, ch, false);
        out += res.text;
        i = res.next;
      } else {
        const res = scanSingleLineString(code, i, ch, false);
        out += res.text;
        i = res.next;
      }
      continue;
    }

    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth > 0) depth -= 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ";" && depth === 0) {
      hasTopLevelSemicolon = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      out += " ";
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return { folded: out.trim(), hasTopLevelSemicolon };
}

export interface PrepareDartOptions {
  readonly pinId?: string;
  readonly nullBindings?: readonly string[];
}

export function prepareDartSnippet(
  code: string,
  options?: PrepareDartOptions,
): PreparedDartSnippet {
  const start = skipLeadingTrivia(code, 0);
  if (start >= code.length) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Dart snippet");
  }
  const leading = code.slice(start);
  if (/^import(?=\s|\/\*|['"])/.test(leading)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Top-level import statements are not supported in Dart eval; use --library <uri-or-suffix> instead.",
    );
  }

  const { folded, hasTopLevelSemicolon } = foldDartSingleLine(code);
  if (!folded) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Dart snippet");
  }

  const isStatements = hasTopLevelSemicolon || BLOCK_STATEMENT_START_RE.test(folded);
  const consumePart = options?.pinId
    ? `muBridge.consumePin(${JSON.stringify(options.pinId)}); `
    : "";
  const nullPart = (options?.nullBindings ?? [])
    .map((name) => `final dynamic ${name} = null; `)
    .join("");
  // Invoke through a dynamic closure so void expressions (e.g. setState) evaluate cleanly to null.
  const body = isStatements
    ? `final dynamic muFn = () { ${folded} }; return muBridge.encode(muFn());`
    : `final dynamic muFn = () => (${folded}); return muBridge.encode(muFn());`;
  const expression = `(() { ${consumePart}${nullPart}${body} })()`;
  return { folded, isStatements, expression };
}
