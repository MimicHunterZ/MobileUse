import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import { DaemonMethod, SdkMethod, SdkModule } from "../schema/index.ts";
import { sdkSourceFiles, sourceStrings } from "./check-wire-format.ts";
import { GENERATED_PROTOCOL_FILES } from "./targets.ts";

const methods = new Set<string>([...Object.values(SdkMethod), ...Object.values(DaemonMethod)]);
const moduleNames = new Set<string>(Object.values(SdkModule).map((m) => m.NAME));
const shortNames = new Set<string>(
  Object.values(SdkModule).flatMap(({ NAME: _, ...rest }) => Object.values(rest)),
);
const sdkMethods = new Set<string>([...Object.values(SdkMethod), ...shortNames]);

function property(node: ESTree.Node): string | undefined {
  if (node.type === "Identifier") return node.name;
  if (node.type === "MemberExpression" && node.property.type === "Identifier") {
    return node.property.name;
  }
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
        if (
          /\bModuleDescriptor\s*\(\s*(?:name\s*[:=]\s*)?$/.test(before) ||
          (/\boverride\s+val\s+name\s*(?::\s*String\s*)?=\s*$/.test(before) &&
            /\bMobileUseModule\b/.test(source))
        ) {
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
