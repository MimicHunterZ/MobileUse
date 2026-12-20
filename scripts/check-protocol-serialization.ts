import { globSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Node, Parser } from "web-tree-sitter";
import {
  collectProtocolFieldNames,
  sdkSourceFiles,
} from "../protocol/codegen/check-wire-format.ts";
import { buildIR } from "../protocol/codegen/ir.ts";
import { GENERATED_PROTOCOL_FILES } from "../protocol/codegen/targets.ts";
import { FLUTTER_CHANNEL_SCHEMAS, PROTOCOL_SCHEMAS } from "../protocol/schema/index.ts";
import { createParser } from "./native-parser.ts";

const protocolTypes = new Set(PROTOCOL_SCHEMAS.map((schema) => schema.$id));
const channelFields = collectProtocolFieldNames(buildIR(FLUTTER_CHANNEL_SCHEMAS));
const serializer = /^(?:jsonValue|toJson)$/;

function serializesProtocolType(node: Node): boolean {
  if (node.type === "class_declaration") {
    const name = node.childForFieldName("name")?.text;
    if (!name || !protocolTypes.has(name) || !node.children.some((c) => c?.text === "extension"))
      return false;
    return (
      node
        .childForFieldName("body")
        ?.namedChildren.some(
          (child) =>
            /^(?:property|function)_declaration$/.test(child?.type ?? "") &&
            serializer.test(child?.childForFieldName("name")?.text ?? ""),
        ) ?? false
    );
  }
  const receiver = node.namedChildren.find((c) => c?.type === "user_type");
  const name = node.namedChildren.find(
    (c) => c?.type === "simple_identifier" || c?.type === "variable_declaration",
  );
  return !!receiver && protocolTypes.has(receiver.text) && !!name && serializer.test(name.text);
}

function hasStaticKeys(node: Node): boolean {
  return node
    .descendantsOfType(["dictionary_literal", "infix_expression", "call_expression"])
    .some((entry) => {
      if (entry.type === "dictionary_literal")
        return entry
          .childrenForFieldName("key")
          .some((key) => key?.type.endsWith("string_literal"));
      if (entry.type === "infix_expression")
        return (
          entry.firstNamedChild?.type === "string_literal" && entry.namedChild(1)?.text === "to"
        );
      return /(?:^|\.)put\s*\(\s*"/.test(entry.text);
    });
}

function buildsObject(node: Node): boolean {
  const callee = node.firstNamedChild?.text;
  if (!callee || !/^(?:JsonObject|(?:JsonValue)?\.object)$/.test(callee)) return false;
  return keyedArgument(node, node.lastNamedChild?.descendantsOfType("value_argument")[0]?.text);
}

function keyedArgument(node: Node, arg: string | undefined): boolean {
  if (hasStaticKeys(node)) return true;
  if (!arg || !/^\w+$/.test(arg)) return false;
  let scope = node.parent;
  while (scope && !["function_body", "computed_property", "lambda_literal"].includes(scope.type))
    scope = scope.parent;
  if (!scope) return false;
  return scope
    .descendantsOfType(["property_declaration", "assignment", "call_expression"])
    .some((other) => {
      if (other.type === "property_declaration") {
        return (
          (other.childForFieldName("name")?.text === arg && hasStaticKeys(other)) ||
          (other.namedChildren.some(
            (c) => c?.type === "variable_declaration" && c.firstNamedChild?.text === arg,
          ) &&
            hasStaticKeys(other))
        );
      }
      if (other.type === "assignment")
        return new RegExp(`^${arg}\\s*\\[\\s*"`).test(other.firstNamedChild?.text ?? "");
      return other.firstNamedChild?.text === `${arg}.put` && /\(\s*"/.test(other.text);
    });
}

export function checkSerialization(parser: Parser, file: string, source: string): string[] {
  const tree = parser.parse(source);
  if (!tree) throw new Error(`Could not parse ${file}`);
  const errors: string[] = [];
  const swift = file.endsWith(".swift");
  try {
    const root = tree.rootNode;
    if (root.hasError) throw new Error(`Invalid syntax in ${file}`);
    if (file.endsWith(".dart")) {
      for (const node of root.descendantsOfType(["pair", "assignment_expression"])) {
        const key =
          node.type === "pair"
            ? node.childForFieldName("key")
            : node.childForFieldName("left")?.descendantsOfType("index_selector").at(-1)
                ?.firstNamedChild;
        if (key?.type === "string_literal" && channelFields.has(key.text.slice(1, -1))) {
          errors.push(
            `${file}:${node.startPosition.row + 1}: Use the generated Flutter channel types.`,
          );
        }
      }
      return errors;
    }
    const declarations = swift
      ? ["class_declaration"]
      : ["function_declaration", "property_declaration"];
    for (const node of root.descendantsOfType(declarations)) {
      if (serializesProtocolType(node))
        errors.push(
          `${file}:${node.startPosition.row + 1}: Use the generated protocol serializer.`,
        );
    }
    for (const node of root.descendantsOfType([
      "call_expression",
      "assignment",
      "value_argument",
    ])) {
      const target = node.firstNamedChild?.text ?? "";
      const writesExt =
        (node.type === "assignment" && /(?:^|\.)ext\??\s*\[/.test(target)) ||
        (node.type === "value_argument" &&
          target === "ext" &&
          keyedArgument(node, node.lastNamedChild?.text));
      if (writesExt || (node.type === "call_expression" && buildsObject(node))) {
        errors.push(
          `${file}:${node.startPosition.row + 1}: Use typed protocol fields. Reserve ext for host metadata.`,
        );
      }
    }
    return errors;
  } finally {
    tree.delete();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = resolve(import.meta.dirname, "..");
  const swift = await createParser("swift");
  const kotlin = await createParser("kotlin");
  const dart = await createParser("dart");
  const files = sdkSourceFiles(root, GENERATED_PROTOCOL_FILES);
  for (const file of globSync("sdk/flutter/mobileuse_flutter/lib/**/*.dart", { cwd: root })) {
    if (!GENERATED_PROTOCOL_FILES.has(file)) files.push(resolve(root, file));
  }
  for (const path of files) {
    if (!/\.(swift|kt|dart)$/.test(path)) continue;
    const parser = path.endsWith(".swift") ? swift : path.endsWith(".dart") ? dart : kotlin;
    for (const error of checkSerialization(
      parser,
      relative(root, path),
      readFileSync(path, "utf8"),
    )) {
      console.error(error);
      process.exitCode = 1;
    }
  }
  swift.delete();
  kotlin.delete();
  dart.delete();
  if (!process.exitCode) console.log("[codegen:check] OK: protocol serialization");
}
