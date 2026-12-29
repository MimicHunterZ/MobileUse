import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipCommentAt } from "./comments.ts";

export interface ParsedDartSnippet {
  readonly folded: string;
  readonly isStatements: boolean;
}

const LEADING_LABELS_RE = /^(?:[A-Za-z_$][\w$]*\s*:\s*)+/;
const BLOCK_STATEMENT_START_RE = /^(?:if|(?:await\s+)?for|while|try)\b/;
const TOP_LEVEL_IMPORT_RE = /^import(?=\s|['"])/;
const RAW_ESCAPE_RE = /[\\"$\r\n]/g;
const RAW_ESCAPE_MAP: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  $: "\\$",
  "\n": "\\n",
  "\r": "\\r",
};

function foldStringAt(code: string, start: number): { text: string; next: number } | null {
  const raw = code[start] === "r" && !/[\w$]/.test(code.charAt(start - 1));
  const offset = raw ? start + 1 : start;
  const quote = code[offset];
  if (quote !== "'" && quote !== '"') return null;
  const triple = code[offset + 1] === quote && code[offset + 2] === quote;
  const closing = triple ? quote.repeat(3) : quote;
  const error = triple
    ? "Unterminated Dart multiline string literal"
    : "Unterminated Dart string literal";
  let i = offset + closing.length;
  if (triple) {
    // Dart strips an immediately following newline in multiline string literals.
    if (code.startsWith("\r\n", i)) i += 2;
    else if (code[i] === "\n") i++;
  }
  if (raw) {
    const end = code.indexOf(closing, i);
    if (end < 0) throw new RpcProtocolError("COMPILE_ERROR", error);
    const content = code.slice(i, end);
    if (!triple) {
      if (/[\r\n]/.test(content)) throw new RpcProtocolError("COMPILE_ERROR", error);
      return { text: code.slice(start, end + 1), next: end + 1 };
    }
    const escaped = content.replace(RAW_ESCAPE_RE, (ch) => RAW_ESCAPE_MAP[ch] ?? ch);
    return { text: `"${escaped}"`, next: end + closing.length };
  }

  const special = /['"\\\r\n]|\$\{/g;
  let text = quote;
  while (i < code.length) {
    special.lastIndex = i;
    const token = special.exec(code);
    if (!token) break;
    text += code.slice(i, token.index);
    i = special.lastIndex;
    if (code.startsWith(closing, token.index)) {
      return { text: text + quote, next: token.index + closing.length };
    }
    if (token[0] === "${") {
      const expr = foldSegment(code, i, true);
      text += `\${${expr.text}}`;
      i = expr.next;
      continue;
    }
    const escaped = token[0] === "\\";
    const ch = escaped ? code.charAt(i++) : token[0];
    if (ch === "\r" || ch === "\n") {
      if (!triple) throw new RpcProtocolError("COMPILE_ERROR", error);
      if (ch === "\r" && code[i] === "\n") i++;
      text += "\\n";
    } else {
      if (escaped || ch === quote) text += "\\";
      text += ch;
    }
  }
  throw new RpcProtocolError("COMPILE_ERROR", error);
}

function foldSegment(
  code: string,
  start: number,
  stopOnCloseBrace: boolean,
): { text: string; next: number; hasStatementSemicolon: boolean } {
  let out = "";
  let i = start;
  let braceDepth = stopOnCloseBrace ? 1 : 0;
  let parenBracketDepth = 0;
  let outerBlock: boolean | undefined;
  let hasStatementSemicolon = false;

  const syntax = /[{}()[\];'"\r\n]|r(?=['"])|\/(?=[/*])/g;
  while (i < code.length) {
    syntax.lastIndex = i;
    const token = syntax.exec(code);
    if (!token) break;
    out += code.slice(i, token.index);
    i = token.index;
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
      outerBlock ??= !stopOnCloseBrace && out.trim().length === 0;
      braceDepth += 1;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth--;
      if (braceDepth === 0) {
        if (stopOnCloseBrace) return { text: out, next: i + 1, hasStatementSemicolon };
        outerBlock = false;
      }
    } else if (ch === "(" || ch === "[") {
      parenBracketDepth += 1;
    } else if (ch === ")" || ch === "]") {
      if (parenBracketDepth > 0) parenBracketDepth -= 1;
    } else if (
      ch === ";" &&
      parenBracketDepth === 0 &&
      (braceDepth === 0 || (braceDepth === 1 && outerBlock))
    ) {
      hasStatementSemicolon = true;
    }
    out += ch === "\r" || ch === "\n" ? " " : ch;
    i += 1;
  }

  if (stopOnCloseBrace) {
    throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Dart string interpolation");
  }
  return { text: out + code.slice(i), next: code.length, hasStatementSemicolon };
}

function isSwitchStatement(code: string): boolean {
  const header = /^switch\s*\(/.exec(code);
  if (!header) return false;
  const tokens = /[(){}[\]'"]|(?<![\w$])r(?=['"])|=>|(?<![\w$])(?:case|default)(?![\w$])/g;
  tokens.lastIndex = header[0].length;
  let parens = 1;
  let brackets = 0;
  let braces = 0;
  for (let token = tokens.exec(code); token; token = tokens.exec(code)) {
    const str = foldStringAt(code, token.index);
    if (str) {
      tokens.lastIndex = str.next;
      continue;
    }
    const ch = token[0];
    if (braces === 0) {
      if (ch === "(") parens++;
      if (ch === ")" && --parens === 0) {
        const body = /^\s*\{/.exec(code.slice(tokens.lastIndex));
        if (!body) return false;
        braces = 1;
        tokens.lastIndex += body[0].length;
      }
      continue;
    }
    if (ch === "(") parens++;
    else if (ch === ")") parens = Math.max(0, parens - 1);
    else if (ch === "[") brackets++;
    else if (ch === "]") brackets = Math.max(0, brackets - 1);
    else if (ch === "{") braces++;
    else if (ch === "}") {
      if (--braces === 0) return !code.slice(tokens.lastIndex).trim();
    } else if (braces === 1 && !parens && !brackets) {
      return ch !== "=>";
    }
  }
  return false;
}

export function parseDartSnippet(code: string): ParsedDartSnippet {
  const { text, hasStatementSemicolon } = foldSegment(code, 0, false);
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
  const unlabelled = folded.replace(LEADING_LABELS_RE, "");
  const isStatements =
    hasStatementSemicolon ||
    BLOCK_STATEMENT_START_RE.test(unlabelled) ||
    isSwitchStatement(unlabelled);
  return { folded, isStatements };
}

export function formatDartSnippet(
  parsed: ParsedDartSnippet,
  nullBindings: readonly string[],
): string {
  const nullPart = nullBindings.map((name) => `final dynamic ${name} = null; `).join("");
  const body = parsed.isStatements ? `{ ${parsed.folded} }` : `=> (${parsed.folded})`;
  // Let Dart infer Future<void> for void expressions before passing the closure to the bridge.
  return `(() { ${nullPart}final muFn = () async ${body}; return muPin.prepare(muFn); })()`;
}
