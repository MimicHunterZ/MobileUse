import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Node, Parser } from "web-tree-sitter";
import { sdkSourceFiles } from "../protocol/codegen/check-wire-format.ts";
import { buildIR } from "../protocol/codegen/ir.ts";
import { buildGenerationPlan } from "../protocol/codegen/plan.ts";
import { GENERATED_PROTOCOL_FILES } from "../protocol/codegen/targets.ts";
import {
  FlutterSnapshotNodeSchema,
  FlutterSnapshotSchema,
  PROTOCOL_SCHEMAS,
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
const modules = `${core}/Module.kt`;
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
const rpcCodecs = new Set([
  `${android("protocol")}/RpcCodec.kt`,
  `${ios}/MobileUseProtocol/RpcCodec.swift`,
]);
const rpcFiles = new Set([session, router, transport, modules]);
const androidTransports = new Set([transport]);
const androidFlutterChannels = new Set([
  `${android("flutter")}/FlutterChannel.kt`,
  `${flutter}/android/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUsePlugin.kt`,
]);
const iosTransports = new Set([session, `${ios}/MobileUseCore/SimulatorServer.swift`]);
const iosFlutterChannels = new Set([
  `${flutter}/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterProvider.swift`,
  `${flutter}/ios/mobileuse_flutter/Sources/mobileuse_flutter/MobileUsePlugin.swift`,
]);

const protocolPlan = buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), []);
const rawNodePlan = protocolPlan.types.find(
  (type) => type.kind === "object" && type.name === "RawNode",
);
export const rawNodeExtIndex =
  rawNodePlan?.kind === "object"
    ? rawNodePlan.nonLiteralFields.findIndex((field) => field.name === "ext")
    : -1;

const protocolNames = new Set(
  [...PROTOCOL_SCHEMAS, FlutterSnapshotNodeSchema, FlutterSnapshotSchema]
    .map((schema) => schema.$id)
    .filter((id): id is string => Boolean(id)),
);
protocolNames.add("FlutterSnapshotPayload");

const rawJson =
  /^(?:Json(?:Codec|Value|Object|Array|String|Bool|Number|Null|StreamWriter|Writer|Encoder|Decoder|Output|Parser|Element|Builder)?|JSON(?:Encoder|Decoder|Serialization|Object|Array|Stringer|Tokener|Writer)|NSJSONSerialization|Gson|Moshi|ObjectMapper|toJson|fromJson|writeJson|jsonValue|jsonObject|encodeToString|decodeFromString|buildJsonObject|buildJsonArray|Codable|Encodable|Decodable)$/;
const envelopes =
  /^(?:RpcRequest|RpcMessage|RpcEvent|RpcSuccessResponse|RpcResponse|RpcErrorResponse|RpcCancel)$/;
const androidTransportTypes = /^(?:LocalSocket|LocalServerSocket)$/;
const androidFlutterChannelTypes =
  /^(?:MethodChannel|BasicMessageChannel|EventChannel|BinaryMessenger)$/;
const androidForbiddenExits =
  /^(?:Socket|ServerSocket|DatagramSocket|SocketChannel|ServerSocketChannel|HttpURLConnection|HttpsURLConnection|URLConnection|openStream)$/;
const iosTransportTypes = /^(?:NWConnection|NWListener)$/;
const iosFlutterChannelTypes =
  /^(?:FlutterMethodChannel|FlutterBasicMessageChannel|FlutterEventChannel|FlutterBinaryMessenger)$/;
const iosForbiddenExits =
  /^(?:CFSocket|CFStream|URLSession|NSURLSession|OutputStream|NSStream|nw_connection_.*|nw_listener_.*)$/;
const dartForbidden =
  /^(?:json|jsonEncode|jsonDecode|JsonEncoder|JsonDecoder|JsonCodec|JsonUtf8Encoder|toJson|fromJson|MethodChannel|OptionalMethodChannel|BasicMessageChannel|EventChannel|BinaryMessenger|BackgroundIsolateBinaryMessenger|defaultBinaryMessenger|setMethodCallHandler|setMessageHandler|invokeMethod|invokeMapMethod|invokeListMethod|sendPlatformMessage|onPlatformMessage|channelBuffers|ChannelBuffers|StandardMethodCodec|StandardMessageCodec|JSONMethodCodec|JSONMessageCodec|StringCodec|BinaryCodec|registerExtension|postEvent|Socket|ServerSocket|HttpClient|WebSocket)$/;
const nativeCOrObjcExt = /\.(?:m|mm|h|c|cc|cpp|cxx|hpp)$/;
const nonAstForbiddenSymbols = /^(?:RpcCodec|RpcFrame|EvalValue|RpcError|RawNode)$/;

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
  return false;
}

function forbiddenExitType(file: string, name: string): boolean {
  if (file.endsWith(".kt") || file.endsWith(".java")) {
    if (androidTransportTypes.test(name)) return !androidTransports.has(file);
    if (androidFlutterChannelTypes.test(name)) return !androidFlutterChannels.has(file);
    return androidForbiddenExits.test(name);
  }
  if (file.endsWith(".swift") || nativeCOrObjcExt.test(file)) {
    if (iosTransportTypes.test(name)) return !iosTransports.has(file);
    if (iosFlutterChannelTypes.test(name)) return !iosFlutterChannels.has(file);
    return iosForbiddenExits.test(name);
  }
  return false;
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
      /^(?:[A-Za-z_][A-Za-z0-9_]*\.)?ext\.isEmpty$/.test(current.text)
    )
      return true;
    if (current.type === "value_argument")
      return /^ext\s*=\s*[A-Za-z_][A-Za-z0-9_]*\.ext$/.test(current.text);
    if (current.type === "assignment")
      return /^[A-Za-z_][A-Za-z0-9_]*\.ext\s*=\s*ext$/.test(current.text);
    if (current.type === "statements" || current.type === "function_body") return false;
  }
  return false;
}

function hasLiteralDictionaryKey(node: Node): boolean {
  return node.childrenForFieldName("key").some((key) => key?.type.endsWith("string_literal"));
}

function hasLiteralToInfix(node: Node): boolean {
  return node.firstNamedChild?.type === "string_literal" && node.namedChild(1)?.text === "to";
}

function hasKotlinLiteralKeyArg(args: Node): boolean {
  const first = args.namedChild(0);
  if (first && !first.children.some((child) => child?.text === "=")) {
    return first.lastNamedChild?.type === "string_literal";
  }
  return args.namedChildren.some(
    (arg) =>
      arg?.children.some((child) => child?.text === "=") &&
      arg.firstNamedChild?.text === "key" &&
      arg.lastNamedChild?.type === "string_literal",
  );
}

function hasLiteralSubscriptWrite(assignment: Node): boolean {
  const target = assignment.childForFieldName("target") ?? assignment.firstNamedChild;
  if (target?.type !== "directly_assignable_expression") return false;
  if (
    target
      .descendantsOfType("indexing_suffix")
      .some((suffix) => suffix.descendantsOfType("string_literal").length > 0)
  )
    return true;
  const direct = target.firstNamedChild;
  if (direct?.type !== "call_expression") return false;
  return direct
    .descendantsOfType("value_argument")
    .some((arg) => arg.childForFieldName("value")?.type.endsWith("string_literal"));
}

function isPosixSocketCall(callee: string, argCount: number): boolean {
  if (/^(?:Darwin|Glibc)\.(?:socket|send|sendto|sendmsg)$/.test(callee)) return true;
  if ((callee === "socket" || callee === "sendmsg") && argCount >= 3) return true;
  if ((callee === "send" || callee === "sendto") && argCount >= 4) return true;
  return false;
}

function isForbiddenTypeInit(typeName: string, file: string, argCount: number): boolean {
  if (typeName === "RpcRequest" || typeName === "RpcEvent") return true;
  if (typeName === "RpcSuccessResponse") return !rpcCodecs.has(file);
  if (typeName === "EvalValue") return !evalEncoders.has(file);
  if (typeName === "RpcError" && argCount > 2) return !rpcCodecs.has(file);
  return false;
}

function directTypeName(typeNode: Node | null): string | null {
  let current = typeNode;
  while (current?.type === "optional_type") {
    current = current.childForFieldName("wrapped") ?? current.firstNamedChild;
  }
  if (current?.type !== "user_type") return null;
  if (current.namedChildren.some((child) => child?.type === "type_arguments")) return null;
  const ids = current.namedChildren.filter((child) => child?.type === "type_identifier");
  return ids.at(-1)?.text.replaceAll("`", "") ?? null;
}

const swiftScopeBoundary = new Set([
  "lambda_literal",
  "computed_property",
  "init_declaration",
  "class_declaration",
  "protocol_declaration",
  "getter_specifier",
  "setter_specifier",
]);

function implicitInitTargetType(node: Node): string | null {
  const parent = node.parent;
  if (parent?.type === "property_declaration") {
    const typeAnnotation = parent.namedChildren.find((child) => child?.type === "type_annotation");
    return directTypeName(typeAnnotation?.firstNamedChild ?? null);
  }
  let fn: Node | null = null;
  if (parent?.type === "control_transfer_statement") {
    for (let cur = parent.parent; cur; cur = cur.parent) {
      if (swiftScopeBoundary.has(cur.type)) break;
      if (cur.type === "function_declaration") {
        fn = cur;
        break;
      }
    }
  } else if (
    parent?.type === "statements" &&
    parent.parent?.type === "function_body" &&
    parent.parent.parent?.type === "function_declaration"
  ) {
    fn = parent.parent.parent;
  }
  if (!fn) return null;
  return directTypeName(fn.childForFieldName("return_type"));
}

function checkCall(node: Node, file: string): boolean {
  const callee = node.firstNamedChild?.text.replaceAll(/\s|`/g, "") ?? "";
  const args = node.lastNamedChild?.namedChildren.find(
    (child) => child?.type === "value_arguments",
  );
  const argCount = args?.namedChildCount ?? 0;
  const bareType =
    callee
      .replace(/\.init$/, "")
      .split(".")
      .pop() ?? "";
  if (isForbiddenTypeInit(bareType, file, argCount)) return true;
  if (callee === ".init") {
    const targetType = implicitInitTargetType(node);
    if (targetType && isForbiddenTypeInit(targetType, file, argCount)) return true;
  }
  if (file.endsWith(".swift") && isPosixSocketCall(callee, argCount)) return true;
  if (!args) return false;
  if (evalEncoders.has(file) || rpcCodecs.has(file)) {
    if (/(?:^|\.)(?:put|putIfAbsent|merge)$/.test(callee) && hasKotlinLiteralKeyArg(args))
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
  if (file.endsWith(".kt") && /(?:^|\.)(?:RawNode|copy)$/.test(callee) && rawNodeExtIndex >= 0) {
    const extArg = args.namedChildCount > rawNodeExtIndex ? args.namedChild(rawNodeExtIndex) : null;
    if (extArg && !extArg.children.some((child) => child?.text === "=")) return true;
  }
  return false;
}

function dartViolations(root: Node, report: (node: Node) => void) {
  for (const node of root.descendantsOfType(["identifier", "type_identifier", "string_literal"])) {
    if (node.type === "string_literal") {
      if (
        /^r?(?:'''|"""|['"])dart:(?:convert|io|ffi)(?:'''|"""|['"])$/.test(node.text) ||
        /[{,]\s*\\?"\w+\\?"\s*:/.test(node.text)
      )
        report(node);
      continue;
    }
    if (dartForbidden.test(node.text)) report(node);
  }
}

export function checkNonAstSource(file: string, source: string): string[] {
  const errors: string[] = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let prevNonSpace = "";
  let prevPrevNonSpace = "";

  const pushError = (tokenLine: number, text: string) => {
    errors.push(
      `${file}:${tokenLine}: Use generated protocol types. Only host adapters supply ext. Forbidden: ${text}`,
    );
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }

    if (file.endsWith(".java") && source.startsWith('"""', i)) {
      i += 3;
      while (i < len) {
        if (source[i] === "\\") {
          if (source[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (source.startsWith('"""', i)) {
          i += 3;
          break;
        }
        if (source[i] === "\n") line += 1;
        i += 1;
      }
      prevPrevNonSpace = prevNonSpace;
      prevNonSpace = '"""';
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (source[i] === "\\") {
          if (source[i + 1] === "\n") line += 1;
          i += 2;
          continue;
        }
        if (source[i] === "\n") line += 1;
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      prevPrevNonSpace = prevNonSpace;
      prevNonSpace = quote;
      continue;
    }

    if (ch && /[A-Za-z_$]/.test(ch)) {
      const start = i;
      const tokenLine = line;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(source[i] ?? "")) i += 1;
      const ident = source.slice(start, i);
      let lookahead = i;
      while (lookahead < len && /\s/.test(source[lookahead] ?? "")) lookahead += 1;
      const isCall = source[lookahead] === "(";
      const isMember = prevNonSpace === "." || (prevPrevNonSpace === "-" && prevNonSpace === ">");

      if (
        rawJson.test(ident) ||
        envelopes.test(ident) ||
        nonAstForbiddenSymbols.test(ident) ||
        ident === "ext" ||
        forbiddenExitType(file, ident) ||
        (nativeCOrObjcExt.test(file) &&
          isCall &&
          !isMember &&
          /^(?:socket|send|sendto|sendmsg)$/.test(ident))
      ) {
        pushError(tokenLine, ident);
      }
      prevPrevNonSpace = prevNonSpace;
      prevNonSpace = ident;
      continue;
    }

    if (ch && !/\s/.test(ch)) {
      prevPrevNonSpace = prevNonSpace;
      prevNonSpace = ch;
    }
    i += 1;
  }

  return errors;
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
        const name = node.text.replaceAll("`", "");
        if (protocolNames.has(name) || name === "ext" || forbiddenExitType(file, name))
          report(node);
      }
      return errors;
    }
    for (const node of root.descendantsOfType([
      "simple_identifier",
      "type_identifier",
      "call_expression",
      "assignment",
      "dictionary_literal",
      "infix_expression",
    ])) {
      if (node.type === "dictionary_literal") {
        if ((evalEncoders.has(file) || rpcCodecs.has(file)) && hasLiteralDictionaryKey(node))
          report(node);
        continue;
      }
      if (node.type === "infix_expression") {
        if ((evalEncoders.has(file) || rpcCodecs.has(file)) && hasLiteralToInfix(node))
          report(node);
        continue;
      }
      if (node.type === "assignment") {
        if ((evalEncoders.has(file) || rpcCodecs.has(file)) && hasLiteralSubscriptWrite(node))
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
        rpcFiles.has(file) &&
        (node.parent?.type === "navigation_suffix" ||
          node.parent?.type === "value_argument_label" ||
          (node.parent?.type === "value_argument" && /^params\s*=/.test(node.parent.text)))
      )
        report(node);
      if (name === "RpcCodec" && !rpcFiles.has(file) && !rpcCodecs.has(file)) report(node);
      if (name === "RpcFrame" && file !== session && file !== treeResponse && !rpcCodecs.has(file))
        report(node);
      if (forbiddenExitType(file, name)) report(node);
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
  for (const path of files) {
    const file = relative(root, path).replaceAll("\\", "/");
    const source = readFileSync(path, "utf8");
    if (!/\.(swift|kt|dart)$/.test(file)) {
      for (const error of checkNonAstSource(file, source)) {
        console.error(error);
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
