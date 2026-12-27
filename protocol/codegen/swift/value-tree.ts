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
    "        enum Step {",
    `            case enter(${input})`,
    "            case finishArray(Int)",
    "            case finishObject([String])",
    "        }",
    "        var stack: [Step] = [.enter(root)]",
    `        var results: [${output}] = []`,
    "        while let step = stack.popLast() {",
    "            switch step {",
    "            case .finishArray(let count):",
    "                let items = Array(results.suffix(count))",
    "                results.removeLast(count)",
    "                results.append(.array(items))",
    "            case .finishObject(let keys):",
    "                let dict = Dictionary(uniqueKeysWithValues: zip(keys, results.suffix(keys.count)))",
    "                results.removeLast(keys.count)",
    "                results.append(.object(dict))",
    "            case .enter(let current):",
    "                switch current {",
    "                case .null:",
    "                    results.append(.null)",
    "                case .bool(let value):",
    "                    results.append(.bool(value))",
    "                case .int(let value):",
    "                    results.append(.int(value))",
    "                case .double(let value):",
    ...(decode
      ? [
          "                    guard value.isFinite else {",
          `                        throw ProtocolDecodeError("Non-finite ${typeName}.double")`,
          "                    }",
        ]
      : []),
    "                    results.append(.double(value))",
    "                case .string(let value):",
    "                    results.append(.string(value))",
    "                case .array(let items):",
    "                    stack.append(.finishArray(items.count))",
    "                    for index in stride(from: items.count - 1, through: 0, by: -1) {",
    "                        stack.append(.enter(items[index]))",
    "                    }",
    "                case .object(let dict):",
    "                    stack.append(.finishObject(Array(dict.keys)))",
    "                    for value in dict.values.reversed() {",
    "                        stack.append(.enter(value))",
    "                    }",
    ...extraCases,
    "                }",
    "            }",
    "        }",
    "        return results.last ?? .null",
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
      "        enum Step {",
      `            case value(${typeName})`,
      "            case byte(UInt8)",
      "            case objectKey(String)",
      "        }",
      "        var stack: [Step] = [.value(root)]",
      "        while let step = stack.popLast() {",
      "            switch step {",
      "            case .byte(let byte):",
      "                writer.byte(byte)",
      "            case .objectKey(let key):",
      "                writer.string(key)",
      "                writer.byte(0x3A)",
      "            case .value(let current):",
      "                switch current {",
      "                case .null:",
      '                    writer.raw("null")',
      "                case .bool(let value):",
      "                    writer.bool(value)",
      "                case .int(let value):",
      "                    writer.int64(value)",
      "                case .double(let value):",
      "                    try writer.double(value)",
      "                case .string(let value):",
      "                    writer.string(value)",
      "                case .array(let items):",
      "                    writer.byte(0x5B)",
      "                    if items.isEmpty {",
      "                        writer.byte(0x5D)",
      "                        continue",
      "                    }",
      "                    stack.append(.byte(0x5D))",
      "                    for index in stride(from: items.count - 1, through: 0, by: -1) {",
      "                        stack.append(.value(items[index]))",
      "                        if index > 0 { stack.append(.byte(0x2C)) }",
      "                    }",
      "                case .object(let dict):",
      "                    writer.byte(0x7B)",
      "                    if dict.isEmpty {",
      "                        writer.byte(0x7D)",
      "                        continue",
      "                    }",
      "                    stack.append(.byte(0x7D))",
      "                    let pairs = Array(dict)",
      "                    for index in stride(from: pairs.count - 1, through: 0, by: -1) {",
      "                        stack.append(.value(pairs[index].value))",
      "                        stack.append(.objectKey(pairs[index].key))",
      "                        if index > 0 { stack.append(.byte(0x2C)) }",
      "                    }",
      ...extraWriteCases,
      "                }",
      "            }",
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
      "        writer.byte(0x7B)",
      "        var first = true",
      "        for (key, entry) in value.entries {",
      "            if !first { writer.byte(0x2C) }",
      "            first = false",
      "            writer.string(key)",
      "            writer.byte(0x3A)",
      "            try writeExtValue(entry, to: &writer)",
      "        }",
      "        writer.byte(0x7D)",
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
      `                case .${tag}(let value):`,
      `                    results.append(encode${name}(value))`,
    );
    write.push(
      `                case .${tag}(let value):`,
      `                    try write${name}(value, to: &writer)`,
    );
  }
  return emitSwiftValueTreeCodec("EvalData", encode, write, streamable);
}
