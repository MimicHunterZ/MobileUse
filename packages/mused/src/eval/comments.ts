import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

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
