import type { FieldPlan, FieldType, PlanType } from "../plan.ts";
import { toSwiftCaseFromMember, toSwiftEnumCase } from "./types.ts";

interface SwiftDecoderConfig {
  visibility: "internal" | "private" | "fileprivate";
  valueType: "JsonValue" | "FlutterJsonValue";
  errorType: "ProtocolDecodeError" | "FlutterDecodeError";
  helperPrefix: "" | "FlutterJsonCodec.";
  allowWireTypes: boolean;
}

export const WIRE_DECODER: SwiftDecoderConfig = {
  visibility: "internal",
  valueType: "JsonValue",
  errorType: "ProtocolDecodeError",
  helperPrefix: "",
  allowWireTypes: true,
};

export const FLUTTER_DECODER: SwiftDecoderConfig = {
  visibility: "private",
  valueType: "FlutterJsonValue",
  errorType: "FlutterDecodeError",
  helperPrefix: "FlutterJsonCodec.",
  allowWireTypes: false,
};

export function emitSwiftJsonTypes(cfg: SwiftDecoderConfig): string[] {
  const cases = [
    ["bool", "Bool"],
    ["int", "Int64"],
    ["double", "Double"],
    ["string", "String"],
    ["array", "[Self]"],
    ["object", "[String: Self]"],
  ] as const;
  const traits = cfg.allowWireTypes ? "Equatable, Sendable, Decodable" : "Decodable";
  const label = cfg.allowWireTypes ? "JSON" : "Flutter JSON";
  return [
    `internal struct ${cfg.errorType}: Error, Equatable, Sendable {`,
    "    internal let message: String",
    "",
    "    internal init(_ message: String) {",
    "        self.message = message",
    "    }",
    "}",
    "",
    `${cfg.visibility} enum ${cfg.valueType}: ${traits} {`,
    "    case null",
    ...cases.map(([name, type]) => `    case ${name}(${type})`),
    "",
    "    init(from decoder: Decoder) throws {",
    "        let container = try decoder.singleValueContainer()",
    "        if container.decodeNil() {",
    "            self = .null",
    ...cases.flatMap(([name, type]) => [
      `        } else if let value = try? container.decode(${type}.self) {`,
      `            self = .${name}(value)`,
    ]),
    "        } else {",
    "            throw DecodingError.dataCorruptedError(",
    "                in: container,",
    `                debugDescription: "Unsupported ${label} value"`,
    "            )",
    "        }",
    "    }",
    "}",
    "",
  ];
}

function swiftDecodeExpr(
  expr: string,
  type: FieldType,
  fieldLabel: string,
  cfg: SwiftDecoderConfig,
  depth = 0,
): string {
  const h = cfg.helperPrefix;
  switch (type.kind) {
    case "string":
      return `try ${h}asString(${expr}, "${fieldLabel}")`;
    case "boolean":
      return `try ${h}asBool(${expr}, "${fieldLabel}")`;
    case "int":
      return `try ${h}asInt(${expr}, "${fieldLabel}")`;
    case "int64":
      return `try ${h}asInt64(${expr}, "${fieldLabel}")`;
    case "double":
      return `try ${h}asDouble(${expr}, "${fieldLabel}")`;
    case "ref":
      return `try decode${type.name}(${expr})`;
    case "array": {
      const itemVar = depth === 0 ? "item" : `item${depth}`;
      return `try ${h}asArray(${expr}, "${fieldLabel}").map { ${itemVar} in ${swiftDecodeExpr(itemVar, type.item, `${fieldLabel}[]`, cfg, depth + 1)} }`;
    }
    case "jsonValue":
    case "jsonObject":
    case "hostExtensions":
    case "evalData":
      if (!cfg.allowWireTypes) {
        throw new Error(`Unsupported Flutter bridge field type: ${type.kind}`);
      }
      if (type.kind === "jsonValue") return expr;
      if (type.kind === "jsonObject") return `try ${h}asObject(${expr}, "${fieldLabel}")`;
      return type.kind === "hostExtensions"
        ? `try decodeHostExtensions(${expr})`
        : `try decodeEvalData(${expr})`;
  }
}

export function emitSwiftFieldDecode(owner: string, f: FieldPlan, cfg: SwiftDecoderConfig): string {
  const h = cfg.helperPrefix;
  const label = `${owner}.${f.name}`;
  if (f.optional) {
    const helper = f.nullable ? "optionalNullable" : "optional";
    return `try ${h}${helper}("${f.name}", in: obj) { raw in ${swiftDecodeExpr("raw", f.type, label, cfg)} }`;
  }
  return swiftDecodeExpr(
    `try ${h}require("${f.name}", in: obj, owner: "${owner}")`,
    f.type,
    label,
    cfg,
  );
}

export function emitSwiftTypeDecoder(def: PlanType, cfg: SwiftDecoderConfig): string[] {
  const h = cfg.helperPrefix;
  switch (def.kind) {
    case "stringEnum":
      return [
        `    ${cfg.visibility} static func decode${def.name}(_ value: ${cfg.valueType}) throws -> ${def.name} {`,
        `        try ${h}asEnum(value, "${def.name}")`,
        "    }",
      ];
    case "discriminatedUnion": {
      const lines = [
        `    ${cfg.visibility} static func decode${def.name}(_ value: ${cfg.valueType}) throws -> ${def.name} {`,
        `        let obj = try ${h}asObject(value, "${def.name}")`,
        `        let tag = try ${h}asString(try ${h}require("${def.discriminator}", in: obj, owner: "${def.name}"), "${def.name}.${def.discriminator}")`,
        "        switch tag {",
      ];
      for (const v of def.variants) {
        const caseName = toSwiftEnumCase(v.tagValue);
        lines.push(
          `        case "${v.tagValue}":`,
          `            return .${caseName}(try decode${v.memberName}(.object(obj)))`,
        );
      }
      lines.push(
        "        default:",
        `            throw ${cfg.errorType}("Unknown ${def.name}.${def.discriminator}: \\(tag)")`,
        "        }",
        "    }",
      );
      return lines;
    }
    case "object": {
      const lines: string[] = [];
      if (def.strictKeys) {
        lines.push(
          `    private static let keys${def.name}: Set<String> = [${def.fields.map((f) => JSON.stringify(f.name)).join(", ")}]`,
        );
      }
      const read = def.strictKeys
        ? `strictObject(value, "${def.name}", keys${def.name})`
        : `asObject(value, "${def.name}")`;
      const binding = def.fields.length === 0 ? "_" : "let obj";
      lines.push(
        `    ${cfg.visibility} static func decode${def.name}(_ value: ${cfg.valueType}) throws -> ${def.name} {`,
        `        ${binding} = try ${h}${read}`,
      );
      for (const field of def.literalFields) {
        lines.push(
          `        try ${h}requireLiteral(obj, "${def.name}", "${field.name}", ${JSON.stringify(field.literalString)})`,
        );
      }
      if (def.nonLiteralFields.length === 0) {
        lines.push(`        return ${def.name}()`);
      } else {
        lines.push(`        return ${def.name}(`);
        def.nonLiteralFields.forEach((f, idx) => {
          const comma = idx === def.nonLiteralFields.length - 1 ? "" : ",";
          lines.push(`            ${f.name}: ${emitSwiftFieldDecode(def.name, f, cfg)}${comma}`);
        });
        lines.push("        )");
      }
      lines.push("    }");
      return lines;
    }
    case "shapeUnion": {
      if (!cfg.allowWireTypes) {
        throw new Error(`Unsupported shapeUnion in Flutter bridge: ${def.name}`);
      }
      const lines = [
        `    ${cfg.visibility} static func decode${def.name}(_ value: ${cfg.valueType}) throws -> ${def.name} {`,
        `        let obj = try ${h}asObject(value, "${def.name}")`,
        "        let keys = Set(obj.keys)",
      ];
      def.variants.forEach((v, idx) => {
        const caseName = toSwiftCaseFromMember(def.name, v.memberName);
        const checks = v.checks.map(
          ({ key, present }) => `${present ? "" : "!"}keys.contains("${key}")`,
        );
        const prefix = idx === 0 ? "if" : "} else if";
        lines.push(
          `        ${prefix} ${checks.join(" && ")} {`,
          `            return .${caseName}(try decode${v.memberName}(.object(obj)))`,
        );
      });
      lines.push(
        "        } else {",
        `            throw ${cfg.errorType}("Cannot match ${def.name} for keys: \\(keys.sorted())")`,
        "        }",
        "    }",
      );
      return lines;
    }
  }
}

export function emitSwiftJsonPrimitives({
  modifier,
  valueType,
  errorType,
}: {
  modifier: string;
  valueType: string;
  errorType: string;
}): string[] {
  return [
    `    ${modifier} func asObject(_ value: ${valueType}, _ label: String) throws -> [String: ${valueType}] {`,
    "        guard case .object(let fields) = value else {",
    `            throw ${errorType}("Expected object for \\(label)")`,
    "        }",
    "        return fields",
    "    }",
    "",
    `    ${modifier} func strictObject(_ value: ${valueType}, _ label: String, _ keys: Set<String>) throws -> [String: ${valueType}] {`,
    "        let obj = try asObject(value, label)",
    "        guard keys.isSuperset(of: obj.keys) else {",
    `            throw ${errorType}("Unexpected field in \\(label)")`,
    "        }",
    "        return obj",
    "    }",
    "",
    `    ${modifier} func requireLiteral(_ obj: [String: ${valueType}], _ owner: String, _ key: String, _ expected: String) throws {`,
    '        let actual = try asString(try require(key, in: obj, owner: owner), "\\(owner).\\(key)")',
    "        guard actual == expected else {",
    `            throw ${errorType}("Expected \\(owner).\\(key) == '\\(expected)', got '\\(actual)'")`,
    "        }",
    "    }",
    "",
    `    ${modifier} func asArray(_ value: ${valueType}, _ label: String) throws -> [${valueType}] {`,
    "        guard case .array(let items) = value else {",
    `            throw ${errorType}("Expected array for \\(label)")`,
    "        }",
    "        return items",
    "    }",
    "",
    `    ${modifier} func asString(_ value: ${valueType}, _ label: String) throws -> String {`,
    "        guard case .string(let text) = value else {",
    `            throw ${errorType}("Expected string for \\(label)")`,
    "        }",
    "        return text",
    "    }",
    "",
    `    ${modifier} func asEnum<T: RawRepresentable>(_ value: ${valueType}, _ label: String) throws -> T where T.RawValue == String {`,
    "        let raw = try asString(value, label)",
    "        guard let decoded = T(rawValue: raw) else {",
    `            throw ${errorType}("Unknown \\(label): \\(raw)")`,
    "        }",
    "        return decoded",
    "    }",
    "",
    `    ${modifier} func asBool(_ value: ${valueType}, _ label: String) throws -> Bool {`,
    "        guard case .bool(let flag) = value else {",
    `            throw ${errorType}("Expected boolean for \\(label)")`,
    "        }",
    "        return flag",
    "    }",
    "",
    `    ${modifier} func asInt(_ value: ${valueType}, _ label: String) throws -> Int {`,
    "        guard case .int(let number) = value, let exact = Int(exactly: number) else {",
    `            throw ${errorType}("Expected integer for \\(label)")`,
    "        }",
    "        return exact",
    "    }",
    "",
    `    ${modifier} func asInt64(_ value: ${valueType}, _ label: String) throws -> Int64 {`,
    "        guard case .int(let number) = value else {",
    `            throw ${errorType}("Expected int64 for \\(label)")`,
    "        }",
    "        return number",
    "    }",
    "",
    `    ${modifier} func asDouble(_ value: ${valueType}, _ label: String) throws -> Double {`,
    "        switch value {",
    "        case .double(let number):",
    "            guard number.isFinite else {",
    `                throw ${errorType}("Non-finite number for \\(label)")`,
    "            }",
    "            return number",
    "        case .int(let number):",
    "            return Double(number)",
    "        default:",
    `            throw ${errorType}("Expected number for \\(label)")`,
    "        }",
    "    }",
    "",
    `    ${modifier} func require(_ key: String, in obj: [String: ${valueType}], owner: String) throws -> ${valueType} {`,
    "        guard let value = obj[key] else {",
    `            throw ${errorType}("Missing required field '\\(key)' in \\(owner)")`,
    "        }",
    "        return value",
    "    }",
    "",
    `    ${modifier} func optional<T>(`,
    "        _ key: String,",
    `        in obj: [String: ${valueType}],`,
    `        _ decode: (${valueType}) throws -> T`,
    "    ) throws -> T? {",
    "        guard let raw = obj[key] else { return nil }",
    "        return try decode(raw)",
    "    }",
    "",
    `    ${modifier} func optionalNullable<T>(`,
    "        _ key: String,",
    `        in obj: [String: ${valueType}],`,
    `        _ decode: (${valueType}) throws -> T`,
    "    ) throws -> T? {",
    "        guard let raw = obj[key] else { return nil }",
    "        if case .null = raw { return nil }",
    "        return try decode(raw)",
    "    }",
  ];
}
