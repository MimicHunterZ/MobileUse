import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipCommentAt } from "./comments.ts";

export interface ParsedSwiftSnippet {
  readonly imports: readonly string[];
  readonly body: string;
}

const ATTR_RE =
  /(?:@(?:testable|preconcurrency|_exported|_implementationOnly|_spiOnly)|@_spi\s*\([^)\r\n]*\))(?=\s|\/\*)/y;
const ACCESS_RE = /(?:public|internal|package|fileprivate|private)(?=\s|\/\*)/y;
const IMPORT_RE = /import(?=\s|\/\*)/y;

function skipTrivia(code: string, start: number): number {
  let offset = start;
  while (offset < code.length) {
    if (/\s/.test(code[offset] ?? "")) {
      offset += 1;
      continue;
    }
    const afterComment = skipCommentAt(code, offset, "Swift");
    if (afterComment === undefined) break;
    offset = afterComment;
  }
  return offset;
}

function isPlatformImport(statement: string): boolean {
  let text = "";
  for (let i = 0; i < statement.length; ) {
    const next = skipCommentAt(statement, i, "Swift");
    text += next === undefined ? statement[i] : " ";
    i = next ?? i + 1;
  }
  return /^import\s+(?:Foundation|UIKit)\s*;?$/.test(text);
}

function afterImportKeyword(code: string, offset: number): number | undefined {
  let sawAccess = false;
  while (offset < code.length) {
    ATTR_RE.lastIndex = offset;
    ACCESS_RE.lastIndex = offset;
    if (ATTR_RE.test(code)) {
      offset = skipTrivia(code, ATTR_RE.lastIndex);
    } else if (!sawAccess && ACCESS_RE.test(code)) {
      sawAccess = true;
      offset = skipTrivia(code, ACCESS_RE.lastIndex);
    } else {
      IMPORT_RE.lastIndex = offset;
      return IMPORT_RE.test(code) ? IMPORT_RE.lastIndex : undefined;
    }
  }
  return undefined;
}

function importEnd(code: string, offset: number): number {
  while (offset < code.length) {
    const ch = code[offset];
    if (ch === ";") return offset + 1;
    if (ch === "\r" || ch === "\n" || code.startsWith("//", offset)) break;
    const next = skipCommentAt(code, offset, "Swift");
    // A newline in a Swift block comment also terminates the statement.
    if (next !== undefined && /[\r\n]/.test(code.slice(offset, next))) break;
    offset = next ?? offset + 1;
  }
  return offset;
}

export function parseSwiftSnippet(code: string): ParsedSwiftSnippet {
  const imports: string[] = [];
  let offset = skipTrivia(code, 0);
  while (offset < code.length) {
    const start = afterImportKeyword(code, offset);
    if (start === undefined) return { imports, body: code.slice(offset) };
    const end = importEnd(code, start);
    const statement = code.slice(offset, end).trim();
    if (!isPlatformImport(statement)) imports.push(statement);
    offset = skipTrivia(code, end);
  }
  throw new RpcProtocolError("INVALID_ARGS", "Expected a Swift snippet");
}
