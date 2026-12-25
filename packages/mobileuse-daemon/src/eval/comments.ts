import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export function skipLineComment(code: string, from: number): number {
  let i = from;
  while (i < code.length && code[i] !== "\n" && code[i] !== "\r") {
    i += 1;
  }
  return i;
}

export function skipNestedBlockComment(code: string, from: number, language: string): number {
  const delimiters = /\/\*|\*\//g;
  delimiters.lastIndex = from;
  let depth = 1;
  while (depth > 0) {
    const next = delimiters.exec(code);
    if (!next) {
      throw new RpcProtocolError("COMPILE_ERROR", `Unterminated ${language} comment`);
    }
    depth += next[0] === "/*" ? 1 : -1;
  }
  return delimiters.lastIndex;
}

export function skipCommentAt(code: string, offset: number, language: string): number | undefined {
  if (code[offset] !== "/") return undefined;
  const next = code[offset + 1];
  if (next === "/") return skipLineComment(code, offset + 2);
  if (next === "*") return skipNestedBlockComment(code, offset + 2, language);
  return undefined;
}
