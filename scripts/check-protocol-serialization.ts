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
import {
  FLUTTER_CHANNEL_SCHEMAS,
  PROTOCOL_SCHEMAS,
  RawNodeSchema,
} from "../protocol/schema/index.ts";
import { createParser } from "./native-parser.ts";

const android = (module: string) =>
  `sdk/android/mobileuse-${module}/src/main/kotlin/io/github/mimichunterz/mobileuse/${module}`;
const ios = "sdk/ios/Sources";
const flutter = "sdk/flutter/mobileuse_flutter";
const core = android("core");
const session = `${ios}/MobileUseCore/SimulatorSession.swift`;
const treeResponse = `${ios}/MobileUseCore/TreeResponse.swift`;
const router = `${core}/RpcRouter.kt`;
const transport = `${core}/LocalSocketTransport.kt`;
const spi = new Set([`${core}/NodeSpi.kt`, `${ios}/MobileUseCore/NodeSpi.swift`]);
const codecs = new Set([
  `${android("protocol")}/JsonCodec.kt`,
  `${android("protocol")}/JsonStreamWriter.kt`,
  `${ios}/MobileUseProtocol/JsonValue.swift`,
  `${ios}/MobileUseProtocol/JsonStreamWriter.swift`,
]);
const evalEncoders = new Set([
  `${android("sdk")}/EvalEncoder.kt`,
  `${ios}/MobileUseCore/EvalEncoder.swift`,
]);
const channel = buildIR(FLUTTER_CHANNEL_SCHEMAS);
const channelFields = collectProtocolFieldNames(channel);
channelFields.add("ext");
const channelShapes = channel.flatMap((type) => {
  if (type.kind !== "object") return [];
  const required = type.fields.filter((field) => field.required).map((field) => field.name);
  if (required.length) return [required];
  return type.fields.map((field) => [field.name]);
});
const protocolNames = new Set(PROTOCOL_SCHEMAS.map((schema) => schema.$id));
const extIndex = Object.keys(RawNodeSchema.properties).indexOf("ext");

const rawJson =
  /^(?:Json(?:Codec|Value|Object|Array|String|Bool|Number|Null|StreamWriter|Encoder|Decoder|Output|Parser|Element|Builder)?|JSON(?:Encoder|Decoder|Serialization|Object|Array)|NSJSONSerialization|Gson|Moshi|ObjectMapper|toJson|fromJson|writeJson|jsonValue|jsonObject|encodeToString|decodeFromString|buildJsonObject|buildJsonArray|CodingKey|CodingKeys|Codable|Decodable|Encodable)$/;
const envelopes =
  /^(?:RpcRequest|RpcMessage|RpcEvent|RpcSuccessResponse|RpcResponse|RpcErrorResponse|RpcCancel)$/;
const rpcCodecs = new Set([
  `${android("protocol")}/RpcCodec.kt`,
  `${ios}/MobileUseProtocol/RpcCodec.swift`,
]);
const modules = `${core}/Module.kt`;
const rpcFiles = new Set([session, router, transport, modules]);

function allowed(file: string, name: string) {
  if (spi.has(file)) return name === "JsonValue";
  if (evalEncoders.has(file))
    return /^(?:Json(?:Value|Object|Array|String|Bool|Number|Null)|toJson|jsonValue)$/.test(name);
  if (rpcCodecs.has(file))
    return (
      envelopes.test(name) ||
      /^(?:JsonCodec|JsonValue|JsonObject|JSONEncoder|JSONDecoder|Codable|Decodable|fromJson|toJson)$/.test(
        name,
      )
    );
  if (envelopes.test(name)) return rpcFiles.has(file);
  return (file === router || file === modules) && name === "JsonValue";
}

function forwardsMetadata(node: Node): boolean {
  const parent = node.parent;
  if (parent?.type === "pattern" || parent?.type === "variable_declaration")
    return (
      parent.parent?.type === "property_declaration" &&
      /(?:=\s*\[:\]|=\s*LinkedHashMap\(\))$/.test(parent.parent.text)
    );
  for (let current = parent; current; current = current.parent) {
    if (
      current.type === "navigation_expression" &&
      /^(?:builder\.)?ext\.isEmpty$/.test(current.text)
    )
      return true;
    if (current.type === "value_argument") return /^ext\s*=\s*builder\.ext$/.test(current.text);
    if (current.type === "assignment") return /^node\.ext\s*=\s*ext$/.test(current.text);
    if (current.type === "statements" || current.type === "function_body") return false;
  }
  return false;
}

function hasLiteralMapKey(node: Node): boolean {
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

function hasLiteralSubscriptWrite(assignment: Node): boolean {
  const target = assignment.childForFieldName("target") ?? assignment.firstNamedChild;
  if (target?.type !== "directly_assignable_expression") return false;
  return (
    target
      .descendantsOfType("indexing_suffix")
      .some((suffix) => suffix.descendantsOfType("string_literal").length > 0) ||
    target
      .descendantsOfType("call_expression")
      .some((call) =>
        call
          .descendantsOfType("value_argument")
          .some((arg) => arg.childForFieldName("value")?.type.endsWith("string_literal")),
      )
  );
}

function hasTypedJsonLiteralMap(declaration: Node): boolean {
  if (!declaration.descendantsOfType("type_identifier").some((id) => id.text === "JsonValue"))
    return false;
  return hasLiteralMapKey(declaration);
}

function checkCall(node: Node, file: string): boolean {
  const callee = node.firstNamedChild?.text.replaceAll(/\s|`/g, "") ?? "";
  if (/(?:^|\.)Rpc(?:Request|Event)(?:\.init)?$/.test(callee)) return true;
  if (/(?:^|\.)RpcSuccessResponse(?:\.init)?$/.test(callee)) return !rpcCodecs.has(file);
  if (evalEncoders.has(file) || rpcCodecs.has(file)) {
    if (/^(?:JsonObject|(?:JsonValue)?\.object)$/.test(callee) && hasLiteralMapKey(node))
      return true;
    const args = node.lastNamedChild?.firstNamedChild;
    if (args?.type === "value_arguments") {
      if (
        /(?:^|\.)put$/.test(callee) &&
        args.namedChild(0)?.firstNamedChild?.type === "string_literal"
      )
        return true;
      if (
        /(?:^|\.)updateValue$/.test(callee) &&
        args.namedChildren.some(
          (arg) =>
            arg?.childForFieldName("name")?.text === "forKey" &&
            arg.childForFieldName("value")?.type.endsWith("string_literal"),
        )
      )
        return true;
    }
  }
  if (callee === ".object") {
    const isVirtualKeyLocal =
      file === `${ios}/MobileUseCore/NodeRegistry.swift` &&
      node.parent?.type === "value_argument" &&
      node.parent.childForFieldName("name")?.text === "local";
    return !evalEncoders.has(file) && !isVirtualKeyLocal;
  }
  if (/\.(?:raw|byte)$/.test(callee)) return true;
  const args = node.lastNamedChild?.firstNamedChild;
  if (args?.type !== "value_arguments") return false;
  if (/(?:^|\.)RpcError(?:\.init)?$/.test(callee) && args.namedChildCount > 2)
    return !rpcCodecs.has(file);
  if (
    callee === ".init" &&
    args.namedChildren.some((arg) => /^(?:method|params|result|data)\s*:/.test(arg?.text ?? ""))
  )
    return true;
  if (file.endsWith(".kt") && /(?:^|\.)(?:RawNode|copy)$/.test(callee) && extIndex >= 0) {
    const extArg = args.namedChildCount > extIndex ? args.namedChild(extIndex) : null;
    if (extArg && !extArg.children.some((child) => child?.text === "=")) return true;
  }
  return false;
}

function dartCallMethodName(argPart: Node): string | undefined {
  const holder = argPart.parent?.type === "selector" ? argPart.parent : argPart;
  const prev = holder.previousNamedSibling;
  if (!prev) return undefined;
  if (prev.type === "identifier") return prev.text;
  return prev.descendantsOfType("identifier").at(-1)?.text;
}

function dartViolations(root: Node, report: (node: Node) => void) {
  for (const node of root.descendantsOfType([
    "identifier",
    "type_identifier",
    "string_literal",
    "assignment_expression",
    "cascade_section",
    "set_or_map_literal",
    "argument_part",
  ])) {
    if (node.type === "argument_part") {
      const method = dartCallMethodName(node);
      if (method === "putIfAbsent" || method === "update" || method === "MapEntry") {
        const key = node.firstNamedChild?.namedChild(0)?.firstNamedChild;
        if (key?.type === "string_literal" && channelFields.has(key.text.slice(1, -1)))
          report(node);
      } else if (method === "addAll") {
        const hasChannelKey = node.descendantsOfType("set_or_map_literal").some((literal) =>
          literal.namedChildren.some((child) => {
            if (child?.type !== "pair") return false;
            const key = child.childForFieldName("key");
            return key?.type === "string_literal" && channelFields.has(key.text.slice(1, -1));
          }),
        );
        if (hasChannelKey) report(node);
      }
      continue;
    }
    if (node.type === "set_or_map_literal") {
      const keys = new Set(
        node.namedChildren.flatMap((child) => {
          if (child?.type !== "pair") return [];
          const key = child.childForFieldName("key");
          return key?.type === "string_literal" ? [key.text.slice(1, -1)] : [];
        }),
      );
      if (
        keys.has("ext") ||
        (keys.size && channelShapes.some((shape) => shape.every((name) => keys.has(name))))
      )
        report(node);
      continue;
    }
    if (node.type === "string_literal") {
      if (/^r?['"]dart:convert['"]$/.test(node.text) || /[{,]\s*\\?"\w+\\?"\s*:/.test(node.text))
        report(node);
      continue;
    }
    if (node.type === "assignment_expression" || node.type === "cascade_section") {
      const left =
        node.type === "cascade_section" ? node.firstNamedChild : node.childForFieldName("left");
      if (
        left
          ?.descendantsOfType("index_selector")
          .some(
            (index) =>
              index.firstNamedChild?.type === "string_literal" &&
              channelFields.has(index.firstNamedChild.text.slice(1, -1)),
          )
      )
        report(node);
      continue;
    }
    if (
      /^(?:json|jsonEncode|jsonDecode|JsonEncoder|JsonDecoder|JsonCodec|toJson|fromJson|setMethodCallHandler|invokeMethod|sendPlatformMessage)$/.test(
        node.text,
      )
    )
      report(node);
  }
}

export function checkSerialization(parser: Parser, file: string, source: string): string[] {
  const tree = parser.parse(source);
  if (!tree) throw new Error(`Could not parse ${file}`);
  const errors: string[] = [];
  function report(node: Node) {
    errors.push(
      `${file}:${node.startPosition.row + 1}: Use generated protocol types. Only host adapters supply ext. Forbidden: ${node.text.slice(0, 64)}`,
    );
  }
  try {
    const root = tree.rootNode;
    if (root.hasError) throw new Error(`Invalid syntax in ${file}`);
    if (file.endsWith(".dart")) {
      dartViolations(root, report);
      return errors;
    }
    if (codecs.has(file)) {
      for (const node of root.descendantsOfType(["simple_identifier", "type_identifier"])) {
        if (protocolNames.has(node.text) || node.text === "ext") report(node);
      }
      return errors;
    }
    for (const node of root.descendantsOfType([
      "simple_identifier",
      "type_identifier",
      "call_expression",
      "assignment",
      "property_declaration",
    ])) {
      if (node.type === "assignment") {
        if ((evalEncoders.has(file) || rpcCodecs.has(file)) && hasLiteralSubscriptWrite(node))
          report(node);
        continue;
      }
      if (node.type === "property_declaration") {
        if ((evalEncoders.has(file) || rpcCodecs.has(file)) && hasTypedJsonLiteralMap(node))
          report(node);
        continue;
      }
      if (node.type === "call_expression") {
        if (checkCall(node, file)) report(node);
        continue;
      }
      const name = node.text.replaceAll("`", "");
      if (name === "ext") {
        if (!spi.has(file) || !forwardsMetadata(node)) report(node);
        continue;
      }
      if (
        name === "params" &&
        file !== router &&
        !rpcCodecs.has(file) &&
        (node.parent?.type === "navigation_suffix" ||
          node.parent?.type === "value_argument_label" ||
          (node.parent?.type === "value_argument" && /^params\s*=/.test(node.parent.text)))
      )
        report(node);
      if (name === "RpcCodec" && !rpcFiles.has(file) && !rpcCodecs.has(file)) report(node);
      if (name === "RpcFrame" && file !== session && file !== treeResponse && !rpcCodecs.has(file))
        report(node);
      if (name === "handleStream" && file !== router && file !== modules) report(node);
      if ((rawJson.test(name) || envelopes.test(name)) && !allowed(file, name)) report(node);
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
  for (const file of globSync(`${flutter}/lib/**/*.dart`, { cwd: root })) {
    if (!GENERATED_PROTOCOL_FILES.has(file)) files.push(resolve(root, file));
  }
  for (const path of files) {
    const file = relative(root, path).replaceAll("\\", "/");
    const source = readFileSync(path, "utf8");
    if (!/\.(swift|kt|dart)$/.test(file)) {
      if (
        source
          .match(/\b\w+\b/g)
          ?.some((name) => rawJson.test(name) || envelopes.test(name) || name === "ext")
      ) {
        console.error(`${file}: Use the generated SDK protocol types for serialization.`);
        process.exitCode = 1;
      }
      continue;
    }
    const parser = path.endsWith(".swift") ? swift : path.endsWith(".dart") ? dart : kotlin;
    for (const error of checkSerialization(parser, file, source)) {
      console.error(error);
      process.exitCode = 1;
    }
  }
  swift.delete();
  kotlin.delete();
  dart.delete();
  if (!process.exitCode) console.log("[codegen:check] OK: protocol serialization");
}
