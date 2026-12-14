import { globSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type ESTree, parseSync, Visitor } from "rolldown/utils";
import type { Node, Parser } from "web-tree-sitter";
import { createParser } from "./native-parser.ts";

const repoRoot = resolve(import.meta.dirname, "..");

const allowed: Record<string, string[]> = {
  protocol: [],
  "packages/protocol": ["protocol"],
  "packages/rpc": ["packages/protocol"],
  "packages/mused": ["packages/protocol", "packages/rpc"],
  "packages/cli": ["packages/protocol", "packages/rpc", "packages/mused"],
  "mobileuse-protocol": [],
  "mobileuse-core": ["mobileuse-protocol"],
  "mobileuse-sdk": ["mobileuse-core"],
  "mobileuse-compose": ["mobileuse-core"],
  "mobileuse-flutter": ["mobileuse-core"],
  MobileUseProtocol: [],
  MobileUseRuntime: [],
  MobileUseCore: ["MobileUseProtocol", "MobileUseRuntime"],
  MobileUseUIKit: ["MobileUseCore", "MobileUseProtocol"],
  MobileUse: ["MobileUseCore", "MobileUseUIKit"],
};

function checkEdge(from: string, to: string, location: string): string[] {
  return allowed[from]?.includes(to) ? [] : [`${location}: forbidden dependency ${from} -> ${to}`];
}

const packages = [
  "protocol",
  ...globSync("packages/*/package.json", { cwd: repoRoot }).map((path) => dirname(path)),
].map((dir) => {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, dir, "package.json"), "utf8"));
  return {
    dir,
    name: manifest.name as string,
    entries: Object.keys(manifest.exports ?? {}),
    manifest,
  };
});

export function checkImport(file: string, specifier: string, line: number): string[] {
  const from = packages.find((pkg) => file.startsWith(`${pkg.dir}/`));
  if (!from) throw new Error(`Unknown package: ${file}`);
  const where = `${file}:${line}`;
  if (specifier.startsWith(".")) {
    const target = join(dirname(file), specifier);
    if (target.startsWith(`${from.dir}/`)) return [];
    if (from.dir === "packages/protocol" && target.startsWith("protocol/schema/")) return [];
    return [`${where}: cross-package relative import ${specifier}`];
  }
  const target = packages.find(
    (pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`),
  );
  if (!target) return [];
  const entry = `.${specifier.slice(target.name.length)}`;
  if (!target.entries.includes(entry)) return [`${where}: private entry ${specifier}`];
  return checkEdge(from.dir, target.dir, where);
}

export function checkSource(file: string, source: string): string[] {
  const errors: string[] = [];
  const result = parseSync(file, source);
  if (result.errors.length) throw new Error(`${file}: ${result.errors[0]?.message}`);
  function check(node: ESTree.Node | null | undefined) {
    if (!node) return;
    const value =
      node.type === "Literal"
        ? node.value
        : node.type === "TemplateLiteral" && !node.expressions.length
          ? node.quasis[0]?.value.cooked
          : null;
    if (typeof value === "string")
      errors.push(...checkImport(file, value, source.slice(0, node.start).split("\n").length));
  }
  new Visitor({
    ImportDeclaration: (n) => check(n.source),
    ExportNamedDeclaration: (n) => check(n.source),
    ExportAllDeclaration: (n) => check(n.source),
    ImportExpression: (n) => check(n.source),
    TSImportType: (n) => check(n.source),
    CallExpression({ callee, arguments: args }) {
      if (
        ["require", "require.resolve", "import.meta.resolve"].includes(
          source.slice(callee.start, callee.end),
        )
      )
        check(args[0]);
    },
  }).visit(result.program);
  return errors;
}

function swiftArgument(call: Node, label: string) {
  const args = call.lastNamedChild?.firstNamedChild;
  return args?.namedChildren
    .find((arg) => arg?.childForFieldName("name")?.text === label)
    ?.childForFieldName("value");
}

function swiftName(value: Node | undefined | null) {
  return value?.type === "line_string_literal" &&
    value.firstNamedChild?.type === "line_str_text" &&
    value.namedChildCount === 1
    ? value.firstNamedChild.text
    : null;
}

function isProductionDependency(project: Node): boolean {
  for (let node = project.parent; node; node = node.parent) {
    if (node.type !== "call_expression") continue;
    const name = node.firstNamedChild?.text;
    if (!name || name === "dependencies") return false;
    if (/^(?:platform|enforcedPlatform)$/.test(name)) continue;
    const configuration = /^(?:dependencies\.)?add$/.test(name)
      ? node.lastNamedChild?.firstNamedChild?.firstNamedChild?.text.replaceAll('"', "")
      : name.replaceAll('"', "");
    return (
      !!configuration &&
      !/^(?:test|androidTest)/.test(configuration) &&
      /(?:api|implementation|compileOnly|runtimeOnly|annotationProcessor|ksp|kapt)$/i.test(
        configuration,
      )
    );
  }
  return false;
}

export function checkNative(parser: Parser, file: string, source: string): string[] {
  const tree = parser.parse(source);
  if (!tree) throw new Error(`Cannot parse ${file}`);
  const errors: string[] = [];
  try {
    if (tree.rootNode.hasError) throw new Error(`Invalid syntax in ${file}`);
    for (const call of tree.rootNode.descendantsOfType("call_expression")) {
      const where = `${file}:${call.startPosition.row + 1}`;
      const name = call.firstNamedChild?.text;
      if (file.endsWith(".kts")) {
        if (name !== "project" || !isProductionDependency(call)) continue;
        const path = call.lastNamedChild?.firstNamedChild?.firstNamedChild?.lastNamedChild;
        if (
          path?.type !== "string_literal" ||
          path.namedChildCount !== 1 ||
          path.firstNamedChild?.type !== "string_content"
        ) {
          errors.push(`${where}: unresolved project dependency`);
          continue;
        }
        errors.push(
          ...checkEdge(basename(dirname(file)), path.firstNamedChild.text.replace(/^:/, ""), where),
        );
        continue;
      }
      if (name !== ".target" && name !== "Target.target") continue;
      const deps = swiftArgument(call, "dependencies");
      if (!deps) continue;
      const from = swiftName(swiftArgument(call, "name"));
      if (!from || deps.type !== "array_literal") {
        errors.push(`${where}: unresolved Swift target dependencies`);
        continue;
      }
      for (const dep of deps.childrenForFieldName("element")) {
        if (!dep) continue;
        const target = swiftName(dep) ?? swiftName(swiftArgument(dep, "name"));
        if (!target) errors.push(`${where}: unresolved Swift dependency`);
        else errors.push(...checkEdge(from, target, `${file}:${dep.startPosition.row + 1}`));
      }
    }
    return errors;
  } finally {
    tree.delete();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const errors: string[] = [];
  for (const { dir, manifest } of packages) {
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    })) {
      errors.push(...checkImport(`${dir}/package.json`, name, 1));
    }
    const root = dir === "protocol" ? "schema" : "src";
    for (const file of globSync(`${dir}/${root}/**/*.ts`, {
      cwd: repoRoot,
      exclude: ["**/*.test.ts"],
    })) {
      errors.push(...checkSource(file, readFileSync(resolve(repoRoot, file), "utf8")));
    }
  }
  for (const lang of ["kotlin", "swift"] as const) {
    const parser = await createParser(lang);
    const files =
      lang === "swift"
        ? ["Package.swift"]
        : globSync("sdk/android/mobileuse-*/build.gradle.kts", { cwd: repoRoot });
    if (!files.length) throw new Error(`No ${lang} manifests`);
    for (const file of files)
      errors.push(...checkNative(parser, file, readFileSync(resolve(repoRoot, file), "utf8")));
    parser.delete();
  }
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
