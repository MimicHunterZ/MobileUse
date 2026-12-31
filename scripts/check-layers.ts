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
  "packages/mobileuse-daemon": ["packages/protocol", "packages/rpc"],
  "packages/cli": ["packages/protocol", "packages/rpc", "packages/mobileuse-daemon"],
  "mobileuse-protocol": [],
  "mobileuse-core": ["mobileuse-protocol"],
  "mobileuse-transport": ["mobileuse-protocol", "mobileuse-core"],
  "mobileuse-sdk": ["mobileuse-core", "mobileuse-transport"],
  "mobileuse-compose": ["mobileuse-core"],
  "mobileuse-flutter": ["mobileuse-core"],
  MobileUseProtocol: [],
  MobileUseRuntime: [],
  MobileUseCore: ["MobileUseProtocol", "MobileUseRuntime"],
  MobileUseTransport: ["MobileUseProtocol", "MobileUseCore"],
  MobileUseUIKit: ["MobileUseCore", "MobileUseProtocol", "MobileUseRuntime"],
  MobileUse: ["MobileUseCore", "MobileUseProtocol", "MobileUseTransport", "MobileUseUIKit"],
  MobileUseFlutterObjC: ["FlutterFramework"],
  mobileuse_flutter: ["FlutterFramework", "MobileUse", "MobileUseProtocol", "MobileUseFlutterObjC"],
};

function checkEdge(from: string, to: string, location: string): string[] {
  if (allowed[from]?.includes(to)) return [];
  const allowedTargets = allowed[from]?.length ? allowed[from].join(", ") : "(none)";
  return [
    `${location}: forbidden dependency ${from} -> ${to}. Allowed dependencies for ${from}: ${allowedTargets}.`,
  ];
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

const inputDir = "packages/mobileuse-daemon/src/input/";
const transportOwners = new Set([
  "adb-touch.ts",
  "adb-input.ts",
  "adb-shell.ts",
  "input-dispatch.ts",
  "simulator-input.ts",
]);
const inputTransport =
  /^packages\/mobileuse-daemon\/src\/(?:input\/(?:input-backend|input-dispatch|adb-[^/]+|simulator-input)|discovery\/(?:adb|simctl)-backend)(?:\.[jt]s)?$/;

function checkInputTransport(file: string, target: string, where: string): string[] {
  if (
    file.startsWith(inputDir) &&
    !transportOwners.has(file.slice(inputDir.length)) &&
    (inputTransport.test(target) || /^(?:node:)?child_process$/.test(target))
  ) {
    return [
      `${where}: only device input dispatch and platform adapters may import ${target}. Return one InputPlan from the router; let bindDeviceInput submit it to the platform backend.`,
    ];
  }
  return [];
}

function checkInternalImport(file: string, target: string, where: string): string[] {
  if (file === "packages/cli/src/call-daemon.ts") {
    return [
      `${where}: generic daemon calls cannot import ${target}. Bind command clients in daemon-client.ts.`,
    ];
  }
  const discovery = "packages/mobileuse-daemon/src/discovery/";
  if (file === `${discovery}simulator-processes.ts`) {
    return [
      `${where}: keep simulator process parsing independent of ${target}. Pass the listing as text.`,
    ];
  }
  if (file === `${discovery}device-directory.ts` && !target.startsWith(discovery)) {
    return [
      `${where}: device discovery cannot import ${target}. Notify consumers when devices change.`,
    ];
  }
  const logs = "packages/mobileuse-daemon/src/logs/";
  if (
    file.startsWith(logs) &&
    !target.startsWith(logs) &&
    !/^packages\/mobileuse-daemon\/src\/(?:lock-manager|request|discovery\/(?:device|device-directory|simulator-processes))(?:\.[jt]s)?$/.test(
      target,
    )
  ) {
    return [
      `${where}: device logs cannot import ${target}. Use the shared lock, device directory and pure process parser.`,
    ];
  }
  const tree = "packages/mobileuse-daemon/src/tree/";
  if (file.startsWith(tree) && !target.startsWith(tree)) {
    return [
      `${where}: offline tree rendering cannot import ${target}. Pass snapshot data to tree functions instead.`,
    ];
  }
  if (
    (file.startsWith("packages/cli/src/commands/") &&
      /^packages\/cli\/src\/(bin|index)(?:\.[jt]s)?$/.test(target)) ||
    (/^packages\/mobileuse-daemon\/src\/[^/]+\//.test(file) &&
      /^packages\/mobileuse-daemon\/src\/(daemon-bin|index|server)(?:\.[jt]s)?$/.test(target))
  ) {
    return [
      `${where}: do not import the entry point ${target}. Import the owning module directly.`,
    ];
  }
  return checkInputTransport(file, target, where);
}

export function checkImport(file: string, specifier: string, line: number): string[] {
  const from = packages.find((pkg) => file.startsWith(`${pkg.dir}/`));
  if (!from) throw new Error(`Unknown package: ${file}`);
  const where = `${file}:${line}`;
  if (specifier.startsWith(".")) {
    const target = join(dirname(file), specifier);
    if (target.startsWith(`${from.dir}/`)) return checkInternalImport(file, target, where);
    if (from.dir === "packages/protocol" && target.startsWith("protocol/schema/")) return [];
    const targetPkg = packages.find((pkg) => target.startsWith(`${pkg.dir}/`));
    const hint = targetPkg
      ? `Import via the workspace package name (${targetPkg.name}) instead.`
      : "Import via the workspace package name instead.";
    return [`${where}: cross-package relative import ${specifier}. ${hint}`];
  }
  const target = packages.find(
    (pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`),
  );
  if (!target) return checkInputTransport(file, specifier, where);
  const entry = `.${specifier.slice(target.name.length)}`;
  if (!target.entries.includes(entry)) {
    const exportsList = target.entries.length ? target.entries.join(", ") : "(none)";
    return [
      `${where}: private entry ${specifier}. Use one of ${target.name}'s public exports: ${exportsList}.`,
    ];
  }
  return checkEdge(from.dir, target.dir, where);
}

export function checkSource(file: string, source: string): string[] {
  const errors: string[] = [];
  const result = parseSync(file, source);
  if (result.errors.length) throw new Error(`${file}: ${result.errors[0]?.message}`);
  const emitter =
    /^protocol\/codegen\/emit-([^/]+)\.ts$/.exec(file)?.[1] ??
    /^protocol\/codegen\/(kotlin|swift|dart)\//.exec(file)?.[1];
  function allowedEmitterImport(
    value: unknown,
    typeOnly: boolean,
    declaration?: ESTree.ImportDeclaration | ESTree.ExportNamedDeclaration,
  ) {
    if (
      typeof value !== "string" ||
      !/^\.{1,2}\/[a-zA-Z0-9_./-]+\.ts$/.test(value) ||
      value.endsWith(".test.ts")
    )
      return false;
    const target = join(dirname(file), value);
    if (target === "protocol/codegen/plan.ts") return typeOnly;
    if (!declaration) return false;
    if (target === "protocol/codegen/templates.ts") {
      if (declaration.type !== "ImportDeclaration" || declaration.specifiers.length !== 1)
        return false;
      const spec = declaration.specifiers[0];
      return (
        spec?.type === "ImportSpecifier" &&
        spec.imported.type === "Identifier" &&
        spec.imported.name === `${emitter}Templates`
      );
    }
    return target.startsWith(`protocol/codegen/${emitter}/`);
  }
  function check(
    node: ESTree.Node | null | undefined,
    typeOnly: boolean,
    declaration?: ESTree.ImportDeclaration | ESTree.ExportNamedDeclaration,
  ) {
    if (!node) return;
    const value =
      node.type === "Literal"
        ? node.value
        : node.type === "TemplateLiteral" && !node.expressions.length
          ? node.quasis[0]?.value.cooked
          : null;
    const line = source.slice(0, node.start).split("\n").length;
    if (
      file === "protocol/codegen/templates.ts" &&
      (declaration?.type !== "ImportDeclaration" || value !== "node:fs")
    ) {
      errors.push(`${file}:${line}: template loading may only import node:fs.`);
      return;
    }
    if (emitter && !allowedEmitterImport(value, typeOnly, declaration)) {
      errors.push(
        `${file}:${line}: emitters may only use local ${emitter} helpers, their own templates and plan.ts types. Put shared decisions in buildGenerationPlan.`,
      );
      return;
    }
    if (typeof value === "string") errors.push(...checkImport(file, value, line));
  }
  new Visitor({
    ImportDeclaration: (n) =>
      check(
        n.source,
        n.importKind === "type" ||
          (n.specifiers.length > 0 &&
            n.specifiers.every((s) => s.type === "ImportSpecifier" && s.importKind === "type")),
        n,
      ),
    ExportNamedDeclaration: (n) => check(n.source, false, n),
    TSExternalModuleReference: (n) => check(n.expression, false),
    ExportAllDeclaration: (n) => check(n.source, false),
    ImportExpression: (n) => check(n.source, false),
    TSImportType: (n) => check(n.source, true),
    CallExpression({ callee, arguments: args }) {
      if (
        ["require", "require.resolve", "import.meta.resolve"].includes(
          source.slice(callee.start, callee.end),
        )
      )
        check(args[0], false);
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

// Inspect every branch independently. A dynamic operand makes the whole list unresolved.
function swiftDependencyLists(node: Node | null): Node[] | null {
  if (!node) return null;
  if (node.type === "array_literal") return [node];
  if (node.type === "tuple_expression" && node.namedChildCount === 1)
    return swiftDependencyLists(node.childForFieldName("value"));
  const ternary = node.type === "ternary_expression";
  if (
    !ternary &&
    !(node.type === "additive_expression" && node.children.some((c) => c?.type === "+"))
  )
    return null;
  const left = swiftDependencyLists(node.childForFieldName(ternary ? "if_true" : "lhs"));
  const right = swiftDependencyLists(node.childForFieldName(ternary ? "if_false" : "rhs"));
  return left && right ? [...left, ...right] : null;
}

function productionDependencyConfig(project: Node): string | null {
  for (let node = project.parent; node; node = node.parent) {
    if (node.type !== "call_expression") continue;
    const name = node.firstNamedChild?.text;
    if (!name || name === "dependencies") return null;
    if (/^(?:platform|enforcedPlatform)$/.test(name)) continue;
    const configuration = /^(?:dependencies\.)?add$/.test(name)
      ? node.lastNamedChild?.firstNamedChild?.firstNamedChild?.text.replaceAll('"', "")
      : name.replaceAll('"', "");
    if (
      configuration &&
      !/^(?:test|androidTest)/.test(configuration) &&
      /(?:api|implementation|compileOnly|runtimeOnly|annotationProcessor|ksp|kapt)$/i.test(
        configuration,
      )
    ) {
      return configuration;
    }
    return null;
  }
  return null;
}

const flutterAndroid = "sdk/flutter/mobileuse_flutter/android";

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
        // The host compiles only a Java entry. Check resolved Maven dependencies in the host build.
        if (
          file === `${flutterAndroid}/build.gradle.kts` &&
          (name === "kotlin" ||
            ((name === "apply" || name === "id") && /"[^"]*kotlin/.test(call.text)) ||
            /(?:^|\.)(?:kotlin|resources|manifest)\.src/.test(name ?? ""))
        ) {
          errors.push(`${where}: keep Kotlin and SDK resources in the published Android modules.`);
        }
        if (name !== "project") continue;
        const configuration = productionDependencyConfig(call);
        if (!configuration) continue;
        const path = call.lastNamedChild?.firstNamedChild?.firstNamedChild?.lastNamedChild;
        if (
          path?.type !== "string_literal" ||
          path.namedChildCount !== 1 ||
          path.firstNamedChild?.type !== "string_content"
        ) {
          errors.push(`${where}: unresolved project dependency`);
          continue;
        }
        const from = basename(dirname(file));
        const to = path.firstNamedChild.text.replace(/^:/, "");
        errors.push(...checkEdge(from, to, where));
        if (
          /api$/i.test(configuration) &&
          (from === "mobileuse-transport" || to === "mobileuse-transport")
        ) {
          errors.push(
            `${where}: ${from} must use implementation(project(":${to}")), not ${configuration}, to keep mobileuse-transport encapsulated.`,
          );
        }
        continue;
      }
      if (name !== ".target" && name !== "Target.target") continue;
      const deps = swiftArgument(call, "dependencies");
      if (!deps) continue;
      const from = swiftName(swiftArgument(call, "name"));
      const lists = swiftDependencyLists(deps);
      if (!from || !lists) {
        errors.push(`${where}: unresolved Swift target dependencies`);
        continue;
      }
      for (const dep of lists.flatMap((list) => list.childrenForFieldName("element"))) {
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

const internalSwiftModuleRe =
  /(?:^|\s)import\s+(?:(?:typealias|struct|class|enum|protocol|let|var|func)\s+)?(MobileUseProtocol|MobileUseRuntime|MobileUseCore|MobileUseTransport|MobileUseUIKit|MobileUse|MobileUseFlutterObjC)(?=\s|\.|$|;|\/\/|\/\*)/;

function stripSwiftDirectiveComments(text: string): string {
  return text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripOuterParens(text: string): string {
  let s = text.trim();
  while (s.startsWith("(") && s.endsWith(")")) {
    let depth = 0;
    let wrapsAll = true;
    for (let i = 0; i < s.length - 1; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")" && --depth === 0) {
        wrapsAll = false;
        break;
      }
    }
    if (!wrapsAll || depth !== 1) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitCondition(condition: string, op: "&&" | "||"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < condition.length; i++) {
    const ch = condition[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    else if (depth === 0 && condition.startsWith(op, i)) {
      parts.push(condition.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  parts.push(condition.slice(start));
  return parts;
}

function singleModuleValue(condition: string): boolean | undefined {
  const text = stripOuterParens(condition);
  const alternatives = splitCondition(text, "||");
  if (alternatives.length > 1) {
    const values = alternatives.map(singleModuleValue);
    if (values.includes(true)) return true;
    return values.includes(undefined) ? undefined : false;
  }
  const terms = splitCondition(text, "&&");
  if (terms.length > 1) {
    const values = terms.map(singleModuleValue);
    if (values.includes(false)) return false;
    return values.includes(undefined) ? undefined : true;
  }
  if (text.startsWith("!")) {
    const inner = singleModuleValue(text.slice(1));
    return inner === undefined ? undefined : !inner;
  }
  return text === "MOBILEUSE_SINGLE_MODULE" ? true : undefined;
}

export function checkSwiftSingleModuleImports(
  parser: Parser,
  file: string,
  source: string,
): string[] {
  const tree = parser.parse(source);
  if (!tree) throw new Error(`Cannot parse ${file}`);
  const errors: string[] = [];
  try {
    if (tree.rootNode.hasError) throw new Error(`Invalid syntax in ${file}`);
    const stack: Array<{ guarded: boolean; elseGuarded: boolean }> = [];
    for (const node of tree.rootNode.descendantsOfType(["import_declaration", "directive"])) {
      if (node.type === "directive") {
        const text = node.text.trimStart();
        if (/^#if\b/.test(text)) {
          const cond = singleModuleValue(stripSwiftDirectiveComments(text.slice(3)));
          stack.push({
            guarded: cond === false,
            elseGuarded: cond === true,
          });
        } else if (/^#elseif\b/.test(text)) {
          const top = stack.at(-1);
          if (top) {
            const cond = singleModuleValue(stripSwiftDirectiveComments(text.slice(7)));
            top.guarded = top.elseGuarded || cond === false;
            top.elseGuarded ||= cond === true;
          }
        } else if (/^#else\b/.test(text)) {
          const top = stack.at(-1);
          if (top) {
            top.guarded = top.elseGuarded;
            top.elseGuarded = false;
          }
        } else if (/^#endif\b/.test(text)) {
          stack.pop();
        }
        continue;
      }
      const match = internalSwiftModuleRe.exec(node.text);
      if (!match) continue;
      if (!stack.some((frame) => frame.guarded)) {
        errors.push(
          `${file}:${node.startPosition.row + 1}: unguarded import ${match[1]}. Wrap internal MobileUse imports in #if !MOBILEUSE_SINGLE_MODULE for CocoaPods single-module builds.`,
        );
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
    const root = dir === "protocol" ? "{schema,codegen}" : "src";
    for (const file of globSync(`${dir}/${root}/**/*.ts`, {
      cwd: repoRoot,
      exclude: ["**/*.test.ts"],
    })) {
      errors.push(...checkSource(file, readFileSync(resolve(repoRoot, file), "utf8")));
    }
  }
  const kotlin = await createParser("kotlin");
  try {
    const gradleFiles = globSync("sdk/android/mobileuse-*/build.gradle.kts", { cwd: repoRoot });
    if (!gradleFiles.length) throw new Error("No kotlin manifests");
    for (const file of gradleFiles) {
      errors.push(...checkNative(kotlin, file, readFileSync(resolve(repoRoot, file), "utf8")));
    }
    const entry = `${flutterAndroid}/build.gradle.kts`;
    errors.push(...checkNative(kotlin, entry, readFileSync(resolve(repoRoot, entry), "utf8")));
    for (const file of globSync(`${flutterAndroid}/src/{main,debug,noop,profile,release}/**/*.kt`, {
      cwd: repoRoot,
    })) {
      errors.push(`${file}: move Android Kotlin sources to mobileuse-flutter.`);
    }
  } finally {
    kotlin.delete();
  }
  const swift = await createParser("swift");
  try {
    const swiftManifests = [
      "Package.swift",
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Package.swift",
    ];
    for (const file of swiftManifests) {
      errors.push(...checkNative(swift, file, readFileSync(resolve(repoRoot, file), "utf8")));
    }
    const swiftSources = [
      ...globSync(
        "sdk/ios/Sources/{MobileUseCore,MobileUseTransport,MobileUseUIKit,MobileUse}/**/*.swift",
        {
          cwd: repoRoot,
        },
      ),
      ...globSync(
        "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/**/*.swift",
        { cwd: repoRoot },
      ),
    ];
    if (!swiftSources.length) throw new Error("No swift sources");
    for (const file of swiftSources) {
      errors.push(
        ...checkSwiftSingleModuleImports(
          swift,
          file,
          readFileSync(resolve(repoRoot, file), "utf8"),
        ),
      );
    }
  } finally {
    swift.delete();
  }
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
