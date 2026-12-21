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

function isRawStringStart(code: string, i: number): boolean {
  const next = code[i + 1];
  return (
    code[i] === "r" &&
    (next === "'" || next === '"') &&
    (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1] ?? ""))
  );
}

function foldStringAt(code: string, i: number): { text: string; next: number } | null {
  if (isRawStringStart(code, i)) {
    const quote = code.charAt(i + 1);
    if (code[i + 2] === quote && code[i + 3] === quote) {
      return foldTripleQuoted(code, i, quote, true);
    }
    return scanSingleLineString(code, i, quote, true);
  }
  const ch = code.charAt(i);
  if (ch === "'" || ch === '"') {
    if (code[i + 1] === ch && code[i + 2] === ch) {
      return foldTripleQuoted(code, i, ch, false);
    }
    return scanSingleLineString(code, i, ch, false);
  }
  return null;
}

function foldInterpolationExpr(code: string, start: number): { text: string; next: number } {
  let out = "";
  let i = start;
  let braceDepth = 1;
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
    const str = foldStringAt(code, i);
    if (str) {
      out += str.text;
      i = str.next;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth -= 1;
      if (braceDepth === 0) {
        return { text: out, next: i + 1 };
      }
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
  throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string interpolation");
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

  if (isRaw) {
    const contentStart = i;
    while (i < code.length) {
      if (code.startsWith(closing, i)) {
        const content = code.slice(contentStart, i);
        let escaped = '"';
        for (const ch of content) escaped += escapeRawCharForDoubleQuoted(ch);
        escaped += '"';
        return { text: escaped, next: i + 3 };
      }
      i += 1;
    }
    throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart multiline string literal");
  }

  let out = quote;
  while (i < code.length) {
    if (code.startsWith(closing, i)) {
      return { text: `${out}${quote}`, next: i + 3 };
    }
    const ch = code.charAt(i);
    if (ch === "\\" && i + 1 < code.length) {
      const escaped = code.charAt(i + 1);
      if (escaped === "\r" || escaped === "\n") {
        if (escaped === "\r" && code[i + 2] === "\n") i += 1;
        out += "\\n";
      } else {
        out += ch + escaped;
      }
      i += 2;
      continue;
    }
    if (ch === "$" && code[i + 1] === "{") {
      const expr = foldInterpolationExpr(code, i + 2);
      out += `\${${expr.text}}`;
      i = expr.next;
      continue;
    }
    if (ch === "\r") {
      if (code[i + 1] === "\n") i += 1;
      out += "\\n";
    } else if (ch === "\n") {
      out += "\\n";
    } else if (ch === quote) {
      out += `\\${quote}`;
    } else {
      out += ch;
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
  if (isRaw) {
    while (i < code.length) {
      const ch = code.charAt(i);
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

  let out = quote;
  while (i < code.length) {
    const ch = code.charAt(i);
    if (ch === "\\" && i + 1 < code.length) {
      out += ch + code.charAt(i + 1);
      i += 2;
      continue;
    }
    if (ch === "$" && code[i + 1] === "{") {
      const expr = foldInterpolationExpr(code, i + 2);
      out += `\${${expr.text}}`;
      i = expr.next;
      continue;
    }
    if (ch === quote) {
      return { text: `${out}${quote}`, next: i + 1 };
    }
    if (ch === "\n" || ch === "\r") {
      throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string literal");
    }
    out += ch;
    i += 1;
  }
  throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string literal");
}

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isSwitchStatement(folded: string): boolean {
  if (!/^switch\b/.test(folded)) return false;
  let i = "switch".length;
  while (i < folded.length && /\s/.test(folded.charAt(i))) i += 1;
  if (folded[i] !== "(") return false;
  let parenDepth = 0;
  while (i < folded.length) {
    const str = foldStringAt(folded, i);
    if (str) {
      i = str.next;
      continue;
    }
    const ch = folded.charAt(i);
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        i += 1;
        break;
      }
    }
    i += 1;
  }
  if (parenDepth !== 0) return false;
  while (i < folded.length && /\s/.test(folded.charAt(i))) i += 1;
  if (folded[i] !== "{") return false;
  i += 1;

  let braceDepth = 1;
  let nestedParen = 0;
  let nestedBracket = 0;
  while (i < folded.length) {
    const str = foldStringAt(folded, i);
    if (str) {
      i = str.next;
      continue;
    }
    const ch = folded.charAt(i);
    if (ch === "(") {
      nestedParen += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (nestedParen > 0) nestedParen -= 1;
      i += 1;
      continue;
    }
    if (ch === "[") {
      nestedBracket += 1;
      i += 1;
      continue;
    }
    if (ch === "]") {
      if (nestedBracket > 0) nestedBracket -= 1;
      i += 1;
      continue;
    }
    if (ch === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth -= 1;
      i += 1;
      if (braceDepth === 0) {
        return folded.slice(i).trim().length === 0;
      }
      continue;
    }
    if (braceDepth === 1 && nestedParen === 0 && nestedBracket === 0) {
      if (ch === "=" && folded[i + 1] === ">") {
        return false;
      }
      if (!isIdentChar(folded[i - 1])) {
        if (folded.startsWith("case", i) && !isIdentChar(folded[i + 4])) {
          return true;
        }
        if (folded.startsWith("default", i) && !isIdentChar(folded[i + 7])) {
          return true;
        }
      }
    }
    i += 1;
  }
  return false;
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

    const str = foldStringAt(code, i);
    if (str) {
      out += str.text;
      i = str.next;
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

  const isStatements =
    hasTopLevelSemicolon || BLOCK_STATEMENT_START_RE.test(folded) || isSwitchStatement(folded);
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
