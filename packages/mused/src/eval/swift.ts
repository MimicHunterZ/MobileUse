import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipNestedBlockComment } from "./comments.ts";

export interface ParsedSwiftSnippet {
  readonly imports: readonly string[];
  readonly body: string;
}

export interface FormatSwiftOptions {
  session: number;
  bridgeModule: string;
  address?: string;
}

function skipTrivia(code: string, start: number): number {
  const trivia = /\s+|\/\/[^\r\n]*|\/\*/y;
  let offset = start;
  while (offset < code.length) {
    trivia.lastIndex = offset;
    const token = trivia.exec(code)?.[0];
    if (!token) break;
    offset = trivia.lastIndex;
    if (token === "/*") {
      offset = skipNestedBlockComment(code, offset, "Swift");
    }
  }
  return offset;
}

function stripComments(segment: string): string {
  let out = "";
  let i = 0;
  while (i < segment.length) {
    if (segment[i] === "/" && segment[i + 1] === "/") {
      i += 2;
      while (i < segment.length && segment[i] !== "\n" && segment[i] !== "\r") i += 1;
      out += " ";
      continue;
    }
    if (segment[i] === "/" && segment[i + 1] === "*") {
      i = skipNestedBlockComment(segment, i + 2, "Swift");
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

export function parseSwiftSnippet(code: string): ParsedSwiftSnippet {
  const attrRe =
    /(?:@(?:testable|preconcurrency|_exported|_implementationOnly|_spiOnly)|@_spi\s*\([^)\r\n]*\))(?=\s|\/\*)/y;
  const accessRe = /(?:public|internal|package|fileprivate|private)(?=\s|\/\*)/y;
  const importRe = /import(?=\s|\/\*)/y;
  const imports: string[] = [];
  let offset = 0;

  while (offset < code.length) {
    offset = skipTrivia(code, offset);
    const stmtStart = offset;
    let sawAccess = false;

    while (offset < code.length) {
      attrRe.lastIndex = offset;
      if (attrRe.exec(code)) {
        offset = skipTrivia(code, attrRe.lastIndex);
        continue;
      }
      if (!sawAccess) {
        accessRe.lastIndex = offset;
        if (accessRe.exec(code)) {
          sawAccess = true;
          offset = skipTrivia(code, accessRe.lastIndex);
          continue;
        }
      }
      break;
    }

    importRe.lastIndex = offset;
    if (!importRe.exec(code)) {
      offset = stmtStart;
      break;
    }

    offset = importRe.lastIndex;
    let stmtEnd = offset;
    while (offset < code.length) {
      const ch = code[offset];
      if (ch === "\n" || ch === "\r") {
        stmtEnd = offset;
        break;
      }
      if (ch === ";") {
        offset += 1;
        stmtEnd = offset;
        break;
      }
      if (ch === "/" && code[offset + 1] === "/") {
        stmtEnd = offset;
        offset += 2;
        while (offset < code.length && code[offset] !== "\n" && code[offset] !== "\r") {
          offset += 1;
        }
        break;
      }
      if (ch === "/" && code[offset + 1] === "*") {
        const commentEnd = skipNestedBlockComment(code, offset + 2, "Swift");
        // In Swift, a block comment containing a newline acts as a statement terminator.
        if (/[\r\n]/.test(code.slice(offset + 2, commentEnd - 2))) {
          stmtEnd = offset;
          offset = commentEnd;
          break;
        }
        offset = commentEnd;
        stmtEnd = offset;
        continue;
      }
      offset += 1;
      stmtEnd = offset;
    }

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
): string {
  const selfExpr = options.address ? `MobileUseEvalBridge.object(at: ${options.address})` : "nil";
  return [
    "import UIKit",
    `import ${options.bridgeModule}`,
    ...parsed.imports,
    "({ () -> String in",
    "  let app = UIApplication.shared",
    `  let \`self\`: AnyObject? = ${selfExpr}`,
    `  return MobileUseEvalBridge.evaluate(session: ${options.session}) {`,
    parsed.body,
    "  }",
    "}())",
  ].join("\n");
}
