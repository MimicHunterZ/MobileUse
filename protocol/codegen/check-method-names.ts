import { existsSync, globSync, readdirSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import { DaemonMethod, SdkMethod, SdkModule } from "../schema/index.ts";
import { GENERATED_PROTOCOL_FILES } from "./targets.ts";

const methods = new Set<string>([...Object.values(SdkMethod), ...Object.values(DaemonMethod)]);
const moduleNames = new Set<string>(Object.values(SdkModule).map((m) => m.NAME));
const shortNames = new Set<string>(
  Object.values(SdkModule).flatMap(({ NAME: _, ...rest }) => Object.values(rest)),
);
const sdkMethods = new Set<string>([...Object.values(SdkMethod), ...shortNames]);

const SOURCE_EXTENSIONS = new Set([".swift", ".kt", ".java", ".dart", ".m", ".mm"]);

interface StringToken {
  start: number;
  end: number;
  line: number;
  content: string;
}

function sourceStrings(filePath: string, source: string): StringToken[] {
  const ext = extname(filePath).toLowerCase();
  const isSwift = ext === ".swift";
  const isKotlin = ext === ".kt";
  const isDart = ext === ".dart";
  const nestedComments = isSwift || isKotlin || isDart;
  const charLiterals = !isSwift && !isDart;
  const tripleQuotes = isSwift || isKotlin || isDart || ext === ".java";
  const tripleEscapes = !isKotlin;
  const tokens: StringToken[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  function scanUntil(stopChar: string | null): void {
    let depth = 0;
    while (i < len) {
      const ch = source[i];
      const next = source[i + 1];

      if (stopChar !== null) {
        if ((stopChar === ")" && ch === "(") || (stopChar === "}" && ch === "{")) {
          depth++;
          i++;
          continue;
        }
        if (ch === stopChar) {
          i++;
          if (depth === 0) return;
          depth--;
          continue;
        }
      }

      if (ch === "\n") {
        line++;
        i++;
      } else if (ch === "/" && next === "/") {
        i += 2;
        while (i < len && source[i] !== "\n") i++;
      } else if (ch === "/" && next === "*") {
        i += 2;
        let commentDepth = 1;
        while (i < len && commentDepth > 0) {
          if (source[i] === "\n") {
            line++;
            i++;
          } else if (nestedComments && source[i] === "/" && source[i + 1] === "*") {
            commentDepth++;
            i += 2;
          } else if (source[i] === "*" && source[i + 1] === "/") {
            commentDepth--;
            i += 2;
          } else {
            i++;
          }
        }
      } else if (charLiterals && ch === "'") {
        i++;
        while (i < len) {
          if (source[i] === "\\") {
            if (source[i + 1] === "\n") line++;
            i += 2;
          } else if (source[i] === "'" || source[i] === "\n") {
            if (source[i] === "\n") line++;
            i++;
            break;
          } else {
            i++;
          }
        }
      } else if (
        isDart &&
        ch === "r" &&
        (next === "'" || next === '"') &&
        (i === 0 || !/[A-Za-z0-9_$]/.test(source[i - 1] ?? ""))
      ) {
        const start = i;
        const startLine = line;
        const closing = source[i + 2] === next && source[i + 3] === next ? next.repeat(3) : next;
        i += 1 + closing.length;
        const contentStart = i;
        while (i < len) {
          if (source.startsWith(closing, i)) {
            tokens.push({
              start,
              end: i + closing.length,
              line: startLine,
              content: source.slice(contentStart, i),
            });
            i += closing.length;
            break;
          }
          if (source[i] === "\n") line++;
          i++;
        }
      } else if (isSwift && ch === "#") {
        if (!scanSwiftRaw()) i++;
      } else if (
        tripleQuotes &&
        (ch === '"' || (isDart && ch === "'")) &&
        next === ch &&
        source[i + 2] === ch
      ) {
        scanQuoted(ch, 3);
      } else if (ch === '"' || (isDart && ch === "'")) {
        scanQuoted(ch, 1);
      } else {
        i++;
      }
    }
  }

  function scanSwiftRaw(): boolean {
    let hashes = 0;
    while (i + hashes < len && source[i + hashes] === "#") hashes++;
    if (source[i + hashes] !== '"') return false;
    const start = i;
    const startLine = line;
    const quotes = source[i + hashes + 1] === '"' && source[i + hashes + 2] === '"' ? 3 : 1;
    i += hashes + quotes;
    const closing = '"'.repeat(quotes) + "#".repeat(hashes);
    const escapePrefix = `\\${"#".repeat(hashes)}`;
    let chunkStart = i;
    let content = "";
    while (i < len) {
      if (source.startsWith(escapePrefix, i)) {
        const after = i + escapePrefix.length;
        if (source[after] === "(") {
          content += source.slice(chunkStart, i);
          i = after + 1;
          scanUntil(")");
          chunkStart = i;
        } else {
          if (source[after] === "\n") line++;
          i = Math.min(len, after + 1);
        }
      } else if (source.startsWith(closing, i)) {
        content += source.slice(chunkStart, i);
        i += closing.length;
        tokens.push({ start, end: i, line: startLine, content });
        return true;
      } else {
        if (source[i] === "\n") line++;
        i++;
      }
    }
    return true;
  }

  function scanQuoted(quote: string, quoteLen: 1 | 3): void {
    const start = i;
    const startLine = line;
    const allowEscapes = quoteLen === 1 || tripleEscapes;
    i += quoteLen;
    let chunkStart = i;
    let content = "";
    while (i < len) {
      const ch = source[i];
      if (allowEscapes && ch === "\\") {
        if (isSwift && source[i + 1] === "(") {
          content += source.slice(chunkStart, i);
          i += 2;
          scanUntil(")");
          chunkStart = i;
        } else {
          if (source[i + 1] === "\n") line++;
          i += 2;
        }
      } else if ((isKotlin || isDart) && ch === "$" && source[i + 1] === "{") {
        content += source.slice(chunkStart, i);
        i += 2;
        scanUntil("}");
        chunkStart = i;
      } else if (
        quoteLen === 1
          ? ch === quote
          : ch === quote && source[i + 1] === quote && source[i + 2] === quote
      ) {
        if (quoteLen === 3 && !tripleEscapes) {
          let run = 3;
          while (i + run < len && source[i + run] === quote) run++;
          content += source.slice(chunkStart, i + run - 3);
          i += run;
        } else {
          content += source.slice(chunkStart, i);
          i += quoteLen;
        }
        tokens.push({ start, end: i, line: startLine, content });
        return;
      } else {
        if (ch === "\n") line++;
        i++;
      }
    }
  }

  scanUntil(null);
  return tokens;
}

function collectSourceFiles(
  rootDir: string,
  excludedDirNames: ReadonlySet<string>,
  out: string[],
): void {
  if (!existsSync(rootDir)) return;
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (excludedDirNames.has(entry.name)) continue;
      collectSourceFiles(join(rootDir, entry.name), excludedDirNames, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      out.push(join(rootDir, entry.name));
    }
  }
}

export function sdkSourceFiles(
  repoRoot: string,
  excludedFiles: ReadonlySet<string> = new Set(),
): string[] {
  const files: string[] = [];
  collectSourceFiles(resolve(repoRoot, "sdk/ios/Sources"), new Set(), files);
  collectSourceFiles(
    resolve(repoRoot, "sdk/android"),
    new Set(["build", "bin", ".gradle", "test", "androidTest"]),
    files,
  );
  collectSourceFiles(
    resolve(repoRoot, "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources"),
    new Set(),
    files,
  );
  collectSourceFiles(
    resolve(repoRoot, "sdk/flutter/mobileuse_flutter/android/src"),
    new Set(["test", "androidTest"]),
    files,
  );
  collectSourceFiles(resolve(repoRoot, "sdk/flutter/mobileuse_flutter/lib"), new Set(), files);

  if (excludedFiles.size === 0) return files;
  const excluded = new Set<string>();
  for (const file of excludedFiles) {
    const rel = isAbsolute(file) ? relative(repoRoot, file) : file;
    excluded.add(rel.replaceAll("\\", "/"));
  }
  return files.filter((file) => !excluded.has(relative(repoRoot, file).replaceAll("\\", "/")));
}

function property(node: ESTree.Node): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && node.property.type === "Identifier") {
    return node.property.name;
  }
  return undefined;
}

function isModuleQuery(callee: ESTree.Node): boolean {
  return callee.type === "MemberExpression" && property(callee.object) === "modules";
}

function inMethodDispatch(before: string): boolean {
  let depth = 0;
  for (let i = before.length - 1; i >= 0; i--) {
    if (before[i] === "}") depth++;
    if (before[i] !== "{") continue;
    if (depth-- > 0) continue;
    return /\b(?:when\s*\(\s*(?:\w+\.)?method\s*\)|switch\s+(?:\w+\.)?method)\s*$/.test(
      before.slice(0, i),
    );
  }
  return false;
}

export function findMethodLiterals(file: string, source: string): string[] {
  const violations: string[] = [];
  function report(line: number, value: string) {
    violations.push(`${file}:${line}: Hard-coded RPC name "${value}". Use protocol constants.`);
  }

  if (!file.endsWith(".ts")) {
    for (const { start, end, line, content } of sourceStrings(file, source)) {
      if (!sdkMethods.has(content) && !moduleNames.has(content)) continue;
      const before = source.slice(0, start);
      const after = source.slice(end);
      if (moduleNames.has(content)) {
        if (/\bModuleDescriptor\s*\(\s*(?:name\s*[:=]\s*)?$/.test(before)) {
          report(line, content);
        }
        continue;
      }
      const branch = /^\s*->/.test(after) || /\bcase\s*$/.test(before);
      if (
        /\bmethod\s*(?:[=:]|[!=]==?)\s*$/.test(before) ||
        /\bRpcEvent\s*\(\s*$/.test(before) ||
        /\bmethods\s*(?:(?::[^=\n]*)?=\s*listOf\s*\([^)]*|:\s*\[[^\]]*)$/.test(before) ||
        /^\s*[!=]==?\s*(?:\w+\.)?method\b/.test(after) ||
        (branch && inMethodDispatch(before))
      ) {
        report(line, content);
      }
    }
    return violations;
  }

  const result = parseSync(file, source);
  if (result.errors.length) throw new Error(`${file}: ${result.errors[0]?.message}`);
  function check(node: ESTree.Node | undefined | null, names: ReadonlySet<string>) {
    if (!node) return;
    const value =
      node.type === "Literal"
        ? node.value
        : node.type === "TemplateLiteral" && node.expressions.length === 0
          ? node.quasis[0]?.value.cooked
          : null;
    if (typeof value === "string" && names.has(value)) {
      report(source.slice(0, node.start).split("\n").length, value);
    }
  }
  let moduleQueryDepth = 0;
  new Visitor({
    CallExpression({ callee, arguments: args }) {
      if (isModuleQuery(callee)) moduleQueryDepth++;
      const name = property(callee);
      if (name === "request" || name === "sendEvent") check(args[0], methods);
      if (
        name === "includes" &&
        callee.type === "MemberExpression" &&
        property(callee.object) === "methods"
      ) {
        check(args[0], shortNames);
      }
    },
    "CallExpression:exit"({ callee }) {
      if (isModuleQuery(callee)) moduleQueryDepth--;
    },
    BinaryExpression({ left, right }) {
      for (const [key, value] of [
        [left, right],
        [right, left],
      ] as const) {
        if (property(key) === "method") check(value, methods);
        if (moduleQueryDepth && property(key) === "name") check(value, moduleNames);
      }
    },
    SwitchStatement({ discriminant, cases }) {
      if (property(discriminant) !== "method") return;
      for (const branch of cases) check(branch.test, methods);
    },
    Property({ key, value }) {
      if (property(key) === "method") check(value, methods);
    },
  }).visit(result.program);
  return violations;
}

export function checkMethodNames(repoRoot: string): string[] {
  const files = globSync("packages/*/src/**/*.ts", { cwd: repoRoot, exclude: ["**/*.test.ts"] });
  files.push(
    ...sdkSourceFiles(repoRoot, GENERATED_PROTOCOL_FILES).map((path) => relative(repoRoot, path)),
  );
  return files.flatMap((file) =>
    findMethodLiterals(file, readFileSync(resolve(repoRoot, file), "utf8")),
  );
}
