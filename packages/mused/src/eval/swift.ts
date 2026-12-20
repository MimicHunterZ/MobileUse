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

function skipTrivia(code: string, start: number, allowNewlines: boolean): number {
  const trivia = allowNewlines ? /\s+|\/\/[^\r\n]*|\/\*/y : /[^\S\r\n]+|\/\/[^\r\n]*|\/\*/y;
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
    offset = skipTrivia(code, offset, true);
    const stmtStart = offset;
    let sawAccess = false;

    while (offset < code.length) {
      attrRe.lastIndex = offset;
      if (attrRe.exec(code)) {
        offset = skipTrivia(code, attrRe.lastIndex, true);
        continue;
      }
      if (!sawAccess) {
        accessRe.lastIndex = offset;
        if (accessRe.exec(code)) {
          sawAccess = true;
          offset = skipTrivia(code, accessRe.lastIndex, true);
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
    while (offset < code.length) {
      offset = skipTrivia(code, offset, false);
      const ch = code[offset];
      if (ch === undefined || ch === "\n" || ch === "\r") break;
      if (ch === ";") {
        offset += 1;
        break;
      }
      offset += 1;
    }

    const rawStmt = code.slice(stmtStart, offset).trim();
    if (rawStmt && !isRedundantPlatformImport(rawStmt)) {
      imports.push(rawStmt);
    }
  }

  const body = code.slice(offset);
  if (skipTrivia(body, 0, true) >= body.length) {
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

export function wrapSwiftSnippet(code: string, options: FormatSwiftOptions): string {
  return formatSwiftSnippet(parseSwiftSnippet(code), options);
}
