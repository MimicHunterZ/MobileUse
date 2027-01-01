import type { ValueTreeCodec } from "../plan.ts";
import { toSwiftCaseFromMember } from "./types.ts";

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
    `        ${decode ? "try " : ""}JsonTree.map(root) { current in`,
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
    "                return .children(items) { .array(Array($0)) }",
    "            case .object(let fields):",
    `                return .object(fields, as: ${output}.object)`,
    ...extraCases,
    "            }",
    "        }",
    "    }",
  ];
}

export function emitValueTreeCodec({ typeName, operation, variants }: ValueTreeCodec): string[] {
  const lines: string[] = [];
  switch (operation) {
    case "write":
      lines.push(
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
        ...variants.flatMap(([tag, name]) => [
          `            case .${toSwiftCaseFromMember(typeName, tag)}(let value):`,
          `                try write${name}(value, to: &writer)`,
        ]),
        "            }",
        "            return nil",
        "        }",
        "    }",
      );
      if (typeName === "ExtValue")
        lines.push(
          "",
          "    internal static func writeHostExtensions(_ value: HostExtensions, to writer: inout JsonStreamWriter) throws {",
          "        try writeExtValue(.object(value.entries), to: &writer)",
          "    }",
        );
      break;
    case "decode":
      lines.push(...emitConversion(typeName, operation, []));
      if (typeName === "ExtValue")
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
        );
      break;
    case "encode":
      lines.push(
        ...emitConversion(
          typeName,
          operation,
          variants.flatMap(([tag, name]) => [
            `            case .${toSwiftCaseFromMember(typeName, tag)}(let value):`,
            `                return .scalar(encode${name}(value))`,
          ]),
        ),
      );
      if (typeName === "ExtValue")
        lines.push(
          "",
          "    internal static func encodeHostExtensions(_ value: HostExtensions) -> JsonValue {",
          "        .object(value.entries.mapValues(encodeExtValue))",
          "    }",
        );
      break;
  }
  return lines;
}
