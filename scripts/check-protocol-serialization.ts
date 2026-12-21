import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sdkSourceFiles } from "../protocol/codegen/check-wire-format.ts";
import { GENERATED_PROTOCOL_FILES } from "../protocol/codegen/targets.ts";

const rawJson =
  /^(?:Json(?:Codec|Value|Object|Array|String|Bool|Number|Null|StreamWriter|Writer|Encoder|Decoder|Output|Parser|Element|Builder)?|JSON(?:Encoder|Decoder|Serialization|Object|Array|Stringer|Tokener|Writer)|NSJSONSerialization|toJson|fromJson|writeJson|jsonValue|jsonObject|encodeToString|decodeFromString|Codable|Encodable|Decodable)$/;
const envelopes =
  /^(?:RpcRequest|RpcMessage|RpcEvent|RpcSuccessResponse|RpcResponse|RpcErrorResponse|RpcCancel)$/;
const iosTransportTypes = /^(?:NWConnection|NWListener)$/;
const iosFlutterChannelTypes =
  /^(?:FlutterMethodChannel|FlutterBasicMessageChannel|FlutterEventChannel|FlutterBinaryMessenger)$/;
const iosForbiddenExits =
  /^(?:CFSocket|CFStream|URLSession|NSURLSession|OutputStream|NSStream|nw_connection_.*|nw_listener_.*)$/;
const nativeCOrObjcExt = /\.(?:m|mm|h|c|cc|cpp|cxx|hpp)$/;
const nonAstForbiddenSymbols = /^(?:RpcCodec|RpcFrame|EvalValue|RpcError|RawNode)$/;

function forbiddenExitType(file: string, name: string): boolean {
  if (nativeCOrObjcExt.test(file)) {
    return (
      iosTransportTypes.test(name) ||
      iosFlutterChannelTypes.test(name) ||
      iosForbiddenExits.test(name)
    );
  }
  return false;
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const root = resolve(import.meta.dirname, "..");
  const files = sdkSourceFiles(root, GENERATED_PROTOCOL_FILES);
  for (const path of files) {
    const file = relative(root, path).replaceAll("\\", "/");
    // Dart, Android/Kotlin, and iOS/Swift boundaries are enforced by language visibility and module isolation.
    if (
      file.endsWith(".dart") ||
      file.endsWith(".kt") ||
      file.endsWith(".java") ||
      file.endsWith(".swift")
    ) {
      continue;
    }
    const source = readFileSync(path, "utf8");
    for (const error of checkNonAstSource(file, source)) {
      console.error(error);
      process.exitCode = 1;
    }
  }
  if (!process.exitCode) console.log("[codegen:check] OK: protocol serialization");
}
