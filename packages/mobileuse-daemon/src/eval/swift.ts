import type { EvalThread, IosEvalResolveResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipCommentAt } from "./comments.ts";

export interface ParsedSwiftSnippet {
  readonly imports: readonly string[];
  readonly body: string;
}

export interface FormatSwiftOptions extends IosEvalResolveResult {
  thread: EvalThread;
}

export type AsyncReturnType = "Void" | "Any?";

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

function stripComments(segment: string): string {
  let out = "";
  let i = 0;
  while (i < segment.length) {
    const afterComment = skipCommentAt(segment, i, "Swift");
    if (afterComment !== undefined) {
      i = afterComment;
      out += " ";
      continue;
    }
    out += segment[i];
    i += 1;
  }
  return out;
}

function isRedundantPlatformImport(statement: string): boolean {
  const normalized = stripComments(statement).replace(/;$/, "").trim().replace(/\s+/g, " ");
  return normalized === "import Foundation" || normalized === "import UIKit";
}

function skipImportModifiers(code: string, start: number): number {
  let offset = start;
  let sawAccess = false;
  while (offset < code.length) {
    ATTR_RE.lastIndex = offset;
    if (ATTR_RE.exec(code)) {
      offset = skipTrivia(code, ATTR_RE.lastIndex);
      continue;
    }
    if (!sawAccess) {
      ACCESS_RE.lastIndex = offset;
      if (ACCESS_RE.exec(code)) {
        sawAccess = true;
        offset = skipTrivia(code, ACCESS_RE.lastIndex);
        continue;
      }
    }
    break;
  }
  return offset;
}

function scanImportStatementEnd(
  code: string,
  start: number,
): { stmtEnd: number; nextOffset: number } {
  let offset = start;
  while (offset < code.length) {
    const ch = code[offset];
    if (ch === "\n" || ch === "\r") {
      return { stmtEnd: offset, nextOffset: offset };
    }
    if (ch === ";") {
      return { stmtEnd: offset + 1, nextOffset: offset + 1 };
    }
    const afterComment = skipCommentAt(code, offset, "Swift");
    if (afterComment !== undefined) {
      if (code[offset + 1] === "/") {
        return { stmtEnd: offset, nextOffset: afterComment };
      }
      // In Swift, a block comment containing a newline acts as a statement terminator.
      if (/[\r\n]/.test(code.slice(offset + 2, afterComment - 2))) {
        return { stmtEnd: offset, nextOffset: afterComment };
      }
      offset = afterComment;
      continue;
    }
    offset += 1;
  }
  return { stmtEnd: offset, nextOffset: offset };
}

export function parseSwiftSnippet(code: string): ParsedSwiftSnippet {
  const imports: string[] = [];
  let offset = 0;

  while (offset < code.length) {
    offset = skipTrivia(code, offset);
    const stmtStart = offset;
    const afterModifiers = skipImportModifiers(code, offset);

    IMPORT_RE.lastIndex = afterModifiers;
    if (!IMPORT_RE.exec(code)) {
      offset = stmtStart;
      break;
    }

    const { stmtEnd, nextOffset } = scanImportStatementEnd(code, IMPORT_RE.lastIndex);
    offset = nextOffset;
    const rawStmt = code.slice(stmtStart, stmtEnd).trim();
    if (rawStmt && !isRedundantPlatformImport(rawStmt)) {
      imports.push(rawStmt);
    }
  }

  const body = code.slice(offset);
  if (skipTrivia(body, 0) >= body.length) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Swift snippet");
  }
  return { imports, body };
}

export function formatSwiftSnippet(
  parsed: ParsedSwiftSnippet,
  options: FormatSwiftOptions,
  asyncReturnType: AsyncReturnType | undefined,
): string {
  const selfExpr = options.address ? `MobileUseEvalBridge.object(at: ${options.address})` : "nil";
  const { thread, session, pinId } = options;
  const main = thread === "main";
  const declaration = asyncReturnType
    ? `  ${main ? "@MainActor" : "@Sendable"} func __mobileuseBody() async throws -> ${asyncReturnType} {`
    : `  return MobileUseEvalBridge.evaluate(session: ${session}) {`;
  return [
    "import UIKit",
    `import ${options.bridgeModule}`,
    ...parsed.imports,
    "({ () -> String in",
    "  let app = UIApplication.shared",
    `  let \`self\`: AnyObject? = ${selfExpr}`,
    declaration,
    parsed.body,
    "  }",
    ...(asyncReturnType
      ? [
          `  return MobileUseEvalBridge.register${main ? "Main" : "Worker"}(session: ${session}, pinId: "${pinId}", __mobileuseBody)`,
        ]
      : []),
    "}())",
  ].join("\n");
}
