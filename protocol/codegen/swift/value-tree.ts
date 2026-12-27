import type { EvalDataPlan } from "../plan.ts";

function emitConversion(
  typeName: string,
  direction: "encode" | "decode",
  extraCases: readonly string[],
): string[] {
  const decode = direction === "decode";
  const input = decode ? "JsonValue" : typeName;
  const output = decode ? typeName : "JsonValue";
  return [
    `    internal static func ${direction}${typeName}(_ root: ${input})${decode ? " throws" : ""} -> ${output} {`,
    `        ${decode ? "try " : ""}JsonTree.map(root, array: ${output}.array, object: ${output}.object) { current in`,
    "            switch current {",
    "            case .null:",
    "                return .scalar(.null)",
    "            case .bool(let value):",
    "                return .scalar(.bool(value))",
    "            case .int(let value):",
    "                return .scalar(.int(value))",
    "            case .double(let value):",
    ...(decode
      ? [
          "                guard value.isFinite else {",
          `                    throw ProtocolDecodeError("Non-finite ${typeName}.double")`,
          "                }",
        ]
      : []),
    "                return .scalar(.double(value))",
    "            case .string(let value):",
    "                return .scalar(.string(value))",
    "            case .array(let items):",
    "                return .array(items)",
    "            case .object(let fields):",
    "                return .object(fields)",
    ...extraCases,
    "            }",
    "        }",
    "    }",
  ];
}

function emitSwiftValueTreeCodec(
  typeName: string,
  extraEncodeCases: readonly string[],
  extraWriteCases: readonly string[],
  streamable: boolean,
): string[] {
  const lines = [
    ...emitConversion(typeName, "decode", []),
    "",
    ...emitConversion(typeName, "encode", extraEncodeCases),
  ];
  if (streamable) {
    lines.push(
      "",
      `    internal static func write${typeName}(_ root: ${typeName}, to writer: inout JsonStreamWriter) throws {`,
      "        try writer.writeTree(root) { current, writer in",
      "            switch current {",
      "            case .null:",
      '                writer.raw("null")',
      "            case .bool(let value):",
      "                writer.bool(value)",
      "            case .int(let value):",
      "                writer.int64(value)",
      "            case .double(let value):",
      "                try writer.double(value)",
      "            case .string(let value):",
      "                writer.string(value)",
      "            case .array(let items):",
      "                return .array(items)",
      "            case .object(let fields):",
      "                return .object(fields)",
      ...extraWriteCases,
      "            }",
      "            return nil",
      "        }",
      "    }",
    );
  }
  return lines;
}

export function emitTransportHostExtensionsCodec(streamable: boolean): string[] {
  const lines = emitSwiftValueTreeCodec("ExtValue", [], [], streamable);
  lines.push(
    "",
    "    internal static func decodeHostExtensions(_ value: JsonValue) throws -> HostExtensions {",
    '        let obj = try asObject(value, "HostExtensions")',
    "        let builder = HostExtensions.Builder()",
    "        for (key, entry) in obj {",
    "            builder.put(key, try decodeExtValue(entry))",
    "        }",
    "        return builder.build()",
    "    }",
    "",
    "    internal static func encodeHostExtensions(_ value: HostExtensions) -> JsonValue {",
    "        .object(value.entries.mapValues(encodeExtValue))",
    "    }",
  );
  if (streamable) {
    lines.push(
      "",
      "    internal static func writeHostExtensions(_ value: HostExtensions, to writer: inout JsonStreamWriter) throws {",
      "        try writeExtValue(.object(value.entries), to: &writer)",
      "    }",
    );
  }
  return lines;
}

export function emitTransportEvalDataCodec(plan: EvalDataPlan, streamable: boolean): string[] {
  const encode: string[] = [];
  const write: string[] = [];
  for (const [tag, name] of [
    ["handle", plan.handleType],
    ["summary", plan.summaryType],
  ] as const) {
    if (!name) continue;
    encode.push(
      `            case .${tag}(let value):`,
      `                return .scalar(encode${name}(value))`,
    );
    write.push(
      `            case .${tag}(let value):`,
      `                try write${name}(value, to: &writer)`,
    );
  }
  return emitSwiftValueTreeCodec("EvalData", encode, write, streamable);
}
