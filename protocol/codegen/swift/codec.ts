import type {
  DiscriminatedUnionDef,
  FieldType,
  ObjectPlan,
  ShapeUnionPlan,
  StreamPlan,
  StreamValue,
  StringEnumDef,
} from "../plan.ts";
import { emitSwiftTypeDecoder, WIRE_DECODER } from "./decode.ts";
import {
  swiftIdent,
  swiftRawStringLiteral,
  toSwiftCaseFromMember,
  toSwiftEnumCase,
} from "./types.ts";

function wireEncodeExpr(expr: string, type: FieldType, depth = 0): string {
  switch (type.kind) {
    case "string":
      return `.string(${expr})`;
    case "boolean":
      return `.bool(${expr})`;
    case "int":
      return `.int(Int64(${expr}))`;
    case "int64":
      return `.int(${expr})`;
    case "double":
      return `.double(${expr})`;
    case "jsonValue":
      return expr;
    case "jsonObject":
      return `.object(${expr})`;
    case "hostExtensions":
      return `encodeHostExtensions(${expr})`;
    case "evalData":
      return `encodeEvalData(${expr})`;
    case "ref":
      return `encode${type.name}(${expr})`;
    case "array": {
      const itemVar = depth === 0 ? "item" : `item${depth}`;
      return `.array(${expr}.map { ${itemVar} in ${wireEncodeExpr(itemVar, type.item, depth + 1)} })`;
    }
  }
}

export function emitWireStringEnumCodec(def: StringEnumDef): string[] {
  return [
    `    internal static func encode${def.name}(_ value: ${def.name}) -> JsonValue { .string(value.rawValue) }`,
    "",
    ...emitSwiftTypeDecoder(def, WIRE_DECODER),
  ];
}

export function emitWireObjectCodec(def: ObjectPlan): string[] {
  const { nonLiteralFields } = def;
  const lines: string[] = [];

  // Encode
  if (def.fields.length === 0) {
    lines.push(
      `    internal static func encode${def.name}(_ _: ${def.name}) -> JsonValue { .object([:]) }`,
    );
  } else if (!def.fields.some((f) => f.optional)) {
    const param = nonLiteralFields.length === 0 ? "_ _" : "_ value";
    lines.push(`    internal static func encode${def.name}(${param}: ${def.name}) -> JsonValue {`);
    lines.push("        .object([");
    for (const f of def.fields) {
      const value =
        f.literalString !== undefined
          ? `.string(${JSON.stringify(f.literalString)})`
          : wireEncodeExpr(`value.${swiftIdent(f.name)}`, f.type);
      lines.push(`            "${f.name}": ${value},`);
    }
    lines.push("        ])");
    lines.push("    }");
  } else {
    lines.push(`    internal static func encode${def.name}(_ value: ${def.name}) -> JsonValue {`);
    lines.push("        var fields: [String: JsonValue] = [:]");
    for (const f of def.fields) {
      if (f.literalString !== undefined) {
        lines.push(`        fields["${f.name}"] = .string(${JSON.stringify(f.literalString)})`);
      } else if (f.optional) {
        lines.push(
          `        if let fieldValue = value.${swiftIdent(f.name)} { fields["${f.name}"] = ${wireEncodeExpr("fieldValue", f.type)} }`,
        );
      } else {
        lines.push(
          `        fields["${f.name}"] = ${wireEncodeExpr(`value.${swiftIdent(f.name)}`, f.type)}`,
        );
      }
    }
    lines.push("        return .object(fields)");
    lines.push("    }");
  }

  if (def.stream) {
    lines.push(...emitWireStreamWrite(def.name, def.stream));
  }

  lines.push("", ...emitSwiftTypeDecoder(def, WIRE_DECODER));
  return lines;
}

function streamValue(type: StreamValue, expr: string, indent: string): string {
  switch (type.kind) {
    case "string":
    case "int":
    case "int64":
      return `writer.${type.kind}(${expr})`;
    case "boolean":
      return `writer.bool(${expr})`;
    case "stringEnum":
      return `writer.string(${expr}.rawValue)`;
    case "evalData":
      return `try writeEvalData(${expr}, to: &writer)`;
    case "hostExtensions":
      return `try writeHostExtensions(${expr}, to: &writer)`;
    case "object":
      return `try write${type.name}(${expr}, to: &writer)`;
    case "array": {
      if (type.item.kind === "object") return `try writer.array(${expr}, write${type.item.name})`;
      return `try writer.array(${expr}) { item, writer in ${streamValue(type.item, "item", indent)} }`;
    }
    case "forest":
      return [
        "try writer.writeForest(",
        `    ${expr},`,
        `    children: \\.${swiftIdent(type.children)},`,
        `    childrenPrefix: ${swiftRawStringLiteral(type.prefix)},`,
        `    writeHeader: write${type.name}Header`,
        ")",
      ].join(`\n${indent}`);
    case "double":
    case "jsonValue":
    case "jsonObject":
      return `try writer.${type.kind}(${expr})`;
  }
}

function emitWireStreamWrite(typeName: string, plan: StreamPlan): string[] {
  const fnName = plan.headerOnly ? `write${typeName}Header` : `write${typeName}`;
  const param = plan.fields.every((f) => f.value.kind === "literal") ? "_ _" : "_ value";
  const lines = [
    "",
    `    internal static func ${fnName}(${param}: ${typeName}, to writer: inout JsonStreamWriter) throws {`,
  ];
  if (plan.opening !== "inline") lines.push("        writer.byte(0x7B)");
  if (plan.opening === "trackFirst") lines.push("        var first = true");
  for (const field of plan.fields) {
    const { key, value, presence } = field;
    const member = `value.${swiftIdent(field.name)}`;
    if (presence === "optionalScalar") {
      lines.push(`        writer.optional(${swiftRawStringLiteral(key)}, ${member})`);
      continue;
    }
    const optional = presence === "guarded";
    const indent = optional ? "            " : "        ";
    if (optional) lines.push(`        if let fieldValue = ${member} {`);
    if (field.checkFirst) lines.push(`${indent}if !first { writer.byte(0x2C) }`);
    if (field.markWritten) lines.push(`${indent}first = false`);
    if (value.kind === "literal") {
      lines.push(`${indent}writer.raw(${swiftRawStringLiteral(value.json)})`);
      continue;
    }
    lines.push(`${indent}writer.raw(${swiftRawStringLiteral(key)})`);
    lines.push(indent + streamValue(value, optional ? "fieldValue" : member, indent));
    if (optional) lines.push("        }");
  }
  if (!plan.headerOnly) lines.push("        writer.byte(0x7D)");
  lines.push("    }");
  return lines;
}

export function emitWireDiscriminatedUnionCodec(
  def: DiscriminatedUnionDef,
  isStreamable: boolean,
): string[] {
  const lines: string[] = [
    `    internal static func encode${def.name}(_ value: ${def.name}) -> JsonValue {`,
    "        switch value {",
  ];
  for (const v of def.variants) {
    const caseName = toSwiftEnumCase(v.tagValue);
    lines.push(
      `        case .${caseName}(let member):`,
      `            return encode${v.memberName}(member)`,
    );
  }
  lines.push("        }", "    }", "", ...emitSwiftTypeDecoder(def, WIRE_DECODER));
  if (isStreamable) {
    lines.push(
      "",
      `    internal static func write${def.name}(_ value: ${def.name}, to writer: inout JsonStreamWriter) throws {`,
      "        switch value {",
    );
    for (const v of def.variants) {
      const caseName = toSwiftEnumCase(v.tagValue);
      lines.push(
        `        case .${caseName}(let member):`,
        `            try write${v.memberName}(member, to: &writer)`,
      );
    }
    lines.push("        }", "    }");
  }
  return lines;
}

export function emitWireShapeUnionCodec(def: ShapeUnionPlan): string[] {
  const lines: string[] = [
    `    internal static func encode${def.name}(_ value: ${def.name}) -> JsonValue {`,
    "        switch value {",
  ];
  for (const v of def.variants) {
    const caseName = toSwiftCaseFromMember(def.name, v.memberName);
    lines.push(
      `        case .${caseName}(let member):`,
      `            return encode${v.memberName}(member)`,
    );
  }
  lines.push("        }", "    }", "", ...emitSwiftTypeDecoder(def, WIRE_DECODER));
  return lines;
}
