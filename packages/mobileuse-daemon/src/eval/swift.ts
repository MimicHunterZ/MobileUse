import type { EvalThread, IosEvalResolveResult } from "@mimichunterz/mobileuse-protocol";
import type { ParsedSwiftSnippet } from "./swift-parser.ts";

export interface FormatSwiftOptions extends IosEvalResolveResult {
  thread: EvalThread;
}

export type AsyncReturnType = "Void" | "Any?";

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
