import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipCommentAt } from "./comments.ts";

export interface ParsedDartSnippet {
  readonly folded: string;
  readonly isStatements: boolean;
}

export interface PreparedDartSnippet extends ParsedDartSnippet {
  readonly expression: string;
}

export interface PrepareDartOptions {
  readonly pinId?: string;
  readonly nullBindings?: readonly string[];
}

const BLOCK_STATEMENT_START_RE = /^(?:if|for|while|try)\b/;
const TOP_LEVEL_IMPORT_RE = /^import(?=\s|['"])/;
const RAW_ESCAPE_RE = /[\\"$\r\n]/g;
const RAW_ESCAPE_MAP: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  $: "\\$",
  "\n": "\\n",
  "\r": "\\r",
};

function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function isRawStringStart(code: string, i: number): boolean {
  const next = code[i + 1];
  return code[i] === "r" && (next === "'" || next === '"') && !isIdentChar(code[i - 1]);
}

function foldStringAt(code: string, i: number): { text: string; next: number } | null {
  const isRaw = isRawStringStart(code, i);
  const quoteIdx = isRaw ? i + 1 : i;
  const quote = code.charAt(quoteIdx);
  if (quote !== "'" && quote !== '"') return null;
  const isTriple = code[quoteIdx + 1] === quote && code[quoteIdx + 2] === quote;
  return scanDartString(code, i, quote, isRaw, isTriple);
}

function scanDartString(
  code: string,
  start: number,
  quote: string,
  isRaw: boolean,
  isTriple: boolean,
): { text: string; next: number } {
  const closing = isTriple ? quote.repeat(3) : quote;
  const unterminatedMsg = isTriple
    ? "Unterminated Dart multiline string literal"
    : "Unterminated Dart string literal";
  let i = start + (isRaw ? 1 : 0) + closing.length;

  if (isTriple) {
    // Dart strips an immediately following newline in multiline string literals.
    if (code[i] === "\r" && code[i + 1] === "\n") i += 2;
    else if (code[i] === "\n") i += 1;
  }

  if (isRaw) {
    if (isTriple) {
      const closeIdx = code.indexOf(closing, i);
      if (closeIdx === -1) {
        throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
      }
      const escaped = code
        .slice(i, closeIdx)
        .replace(RAW_ESCAPE_RE, (ch) => RAW_ESCAPE_MAP[ch] ?? ch);
      return { text: `"${escaped}"`, next: closeIdx + 3 };
    }
    while (i < code.length) {
      const ch = code.charAt(i);
      if (ch === quote) return { text: code.slice(start, i + 1), next: i + 1 };
      if (ch === "\n" || ch === "\r") {
        throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
      }
      i += 1;
    }
    throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
  }

  let out = quote;
  while (i < code.length) {
    if (isTriple ? code.startsWith(closing, i) : code.charAt(i) === quote) {
      return { text: `${out}${quote}`, next: i + closing.length };
    }
    const ch = code.charAt(i);
    if (ch === "\\" && i + 1 < code.length) {
      const escaped = code.charAt(i + 1);
      if (escaped === "\r" || escaped === "\n") {
        if (!isTriple) {
          throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
        }
        if (escaped === "\r" && code[i + 2] === "\n") i += 1;
        out += "\\n";
      } else {
        out += ch + escaped;
      }
      i += 2;
      continue;
    }
    if (ch === "$" && code[i + 1] === "{") {
      const expr = foldSegment(code, i + 2, true);
      out += `\${${expr.text}}`;
      i = expr.next;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (!isTriple) {
        throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
      }
      if (ch === "\r" && code[i + 1] === "\n") i += 1;
      out += "\\n";
    } else if (isTriple && ch === quote) {
      out += `\\${quote}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  throw new RpcProtocolError("COMPILE_ERROR", unterminatedMsg);
}

function foldSegment(
  code: string,
  start: number,
  stopOnCloseBrace: boolean,
): { text: string; next: number; hasTopLevelSemicolon: boolean } {
  let out = "";
  let i = start;
  let braceDepth = stopOnCloseBrace ? 1 : 0;
  let parenBracketDepth = 0;
  let hasTopLevelSemicolon = false;

  while (i < code.length) {
    const afterComment = skipCommentAt(code, i, "Dart");
    if (afterComment !== undefined) {
      out += " ";
      i = afterComment;
      continue;
    }

    const str = foldStringAt(code, i);
    if (str) {
      out += str.text;
      i = str.next;
      continue;
    }

    const ch = code.charAt(i);
    if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}") {
      if (stopOnCloseBrace) {
        braceDepth -= 1;
        if (braceDepth === 0) {
          return { text: out, next: i + 1, hasTopLevelSemicolon };
        }
      } else if (braceDepth > 0) {
        braceDepth -= 1;
      }
    } else if (ch === "(" || ch === "[") {
      parenBracketDepth += 1;
    } else if (ch === ")" || ch === "]") {
      if (parenBracketDepth > 0) parenBracketDepth -= 1;
    } else if (ch === ";" && !stopOnCloseBrace && braceDepth === 0 && parenBracketDepth === 0) {
      hasTopLevelSemicolon = true;
    } else if (ch === "\r" || ch === "\n") {
      out += " ";
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  if (stopOnCloseBrace) {
    throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string interpolation");
  }
  return { text: out, next: i, hasTopLevelSemicolon };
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
    switch (ch) {
      case "(":
        nestedParen += 1;
        break;
      case ")":
        if (nestedParen > 0) nestedParen -= 1;
        break;
      case "[":
        nestedBracket += 1;
        break;
      case "]":
        if (nestedBracket > 0) nestedBracket -= 1;
        break;
      case "{":
        braceDepth += 1;
        break;
      case "}":
        braceDepth -= 1;
        if (braceDepth === 0) {
          return folded.slice(i + 1).trim().length === 0;
        }
        break;
      default:
        if (braceDepth === 1 && nestedParen === 0 && nestedBracket === 0) {
          if (ch === "=" && folded[i + 1] === ">") return false;
          if (
            !isIdentChar(folded[i - 1]) &&
            ((folded.startsWith("case", i) && !isIdentChar(folded[i + 4])) ||
              (folded.startsWith("default", i) && !isIdentChar(folded[i + 7])))
          ) {
            return true;
          }
        }
    }
    i += 1;
  }
  return false;
}

export function parseDartSnippet(code: string): ParsedDartSnippet {
  const { text, hasTopLevelSemicolon } = foldSegment(code, 0, false);
  const folded = text.trim();
  if (!folded) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Dart snippet");
  }
  if (TOP_LEVEL_IMPORT_RE.test(folded)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Top-level import statements are not supported in Dart eval; use --library <uri-or-suffix> instead.",
    );
  }
  const isStatements =
    hasTopLevelSemicolon || BLOCK_STATEMENT_START_RE.test(folded) || isSwitchStatement(folded);
  return { folded, isStatements };
}

export function formatDartSnippet(parsed: ParsedDartSnippet, options?: PrepareDartOptions): string {
  const consumePart = options?.pinId
    ? `muBridge.consumePin(${JSON.stringify(options.pinId)}); `
    : "";
  const nullPart = (options?.nullBindings ?? [])
    .map((name) => `final dynamic ${name} = null; `)
    .join("");
  // Invoke through a dynamic closure so void expressions (e.g. setState) evaluate cleanly to null.
  const body = parsed.isStatements
    ? `final dynamic muFn = () { ${parsed.folded} }; return muBridge.encode(muFn());`
    : `final dynamic muFn = () => (${parsed.folded}); return muBridge.encode(muFn());`;
  return `(() { ${consumePart}${nullPart}${body} })()`;
}

export function prepareDartSnippet(
  code: string,
  options?: PrepareDartOptions,
): PreparedDartSnippet {
  const parsed = parseDartSnippet(code);
  return { ...parsed, expression: formatDartSnippet(parsed, options) };
}
