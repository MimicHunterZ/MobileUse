import { createRequire } from "node:module";
import { Language, Parser } from "web-tree-sitter";

await Parser.init();
export async function createParser(platform: "kotlin" | "swift" | "dart") {
  const path = createRequire(import.meta.url).resolve(
    `@lumis-sh/wasm-${platform}/tree-sitter-${platform}.wasm`,
  );
  return new Parser().setLanguage(await Language.load(path));
}
