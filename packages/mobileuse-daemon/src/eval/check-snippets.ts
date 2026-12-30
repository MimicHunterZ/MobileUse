import { strictEqual } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatDartSnippet } from "./dart.ts";
import { parseDartSnippet } from "./dart-parser.ts";
import { formatSwiftSnippet } from "./swift.ts";
import { parseSwiftSnippet } from "./swift-parser.ts";

using dir = mkdtempDisposableSync(join(tmpdir(), "mobileuse-eval-"));
if (process.argv[2] === "swift") {
  const snippet = parseSwiftSnippet(`/* outer /* nested */ */
import /* redundant */ UIKit; @preconcurrency import CoreGraphics /*
*/ let point = CGPoint(x: 20, y: 22)
return Int(point.x + point.y)`);
  const wrapper = formatSwiftSnippet(
    snippet,
    { thread: "worker", session: 1, pinId: "pin-1", bridgeModule: "MobileUseTransport" },
    "Any?",
  );
  execFileSync("swiftc", ["-frontend", "-parse", "-"], { input: wrapper });
  const binary = join(dir.path, "snippet");
  execFileSync("swiftc", ["-o", binary, "-"], {
    input: `${snippet.imports.join("\n")}
func run() -> Int {
${snippet.body}
}
print(run())`,
  });
  strictEqual(execFileSync(binary, { encoding: "utf8" }), "42\n");
} else if (process.argv[2] === "dart") {
  const snippets = [
    `switch (')') {
      ')' => '''answer=\${ /* outer /* nested */ */ 6 *
        7}''',
      _ => r'''\n$raw\\path'''
    }`,
    `switch ('case') { case 'case': return await Future.value(42); default: return 0; }`,
  ];
  const calls = snippets.map((code) => formatDartSnippet(parseDartSnippet(code), []));
  const source = join(dir.path, "snippet.dart");
  writeFileSync(
    source,
    `void main() {}
void check(dynamic muPin) {
  ${calls.join(";\n  ")};
}`,
  );
  execFileSync("dart", ["compile", "kernel", source, "-o", join(dir.path, "snippet.dill")], {
    stdio: "inherit",
  });
} else {
  throw new Error("Expected swift or dart");
}
