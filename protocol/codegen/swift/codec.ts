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

function emitWireWriteValue(expr: string, type: StreamValue, indent: string, depth = 0): string[] {
  switch (type.kind) {
    case "string":
      return [`${indent}writer.string(${expr})`];
    case "boolean":
      return [`${indent}writer.bool(${expr})`];
    case "int":
      return [`${indent}writer.int(${expr})`];
    case "int64":
      return [`${indent}writer.int64(${expr})`];
    case "double":
      return [`${indent}try writer.double(${expr})`];
    case "jsonValue":
      return [`${indent}try writer.jsonValue(${expr})`];
    case "evalData":
      return [`${indent}try writeEvalData(${expr}, to: &writer)`];
    case "jsonObject":
      return [`${indent}try writer.jsonObject(${expr})`];
    case "hostExtensions":
      return [`${indent}try writeHostExtensions(${expr}, to: &writer)`];
    case "stringEnum":
      return [`${indent}writer.string(${expr}.rawValue)`];
    case "object": {
      return [`${indent}try write${type.name}(${expr}, to: &writer)`];
    }
    case "forest": {
      return [
        `${indent}try writer.writeForest(${expr}, children: \\.${swiftIdent(type.children)}, childrenPrefix: ${swiftRawStringLiteral(type.prefix)}) { writer, item in`,
        `${indent}    try write${type.name}Header(item, to: &writer)`,
        `${indent}}`,
      ];
    }
    case "array": {
      const idxVar = depth === 0 ? "i" : `i${depth}`;
      const itemVar = depth === 0 ? "item" : `item${depth}`;
      return [
        `${indent}writer.byte(0x5B)`,
        `${indent}for (${idxVar}, ${itemVar}) in ${expr}.enumerated() {`,
        `${indent}    if ${idxVar} > 0 { writer.byte(0x2C) }`,
        ...emitWireWriteValue(itemVar, type.item, `${indent}    `, depth + 1),
        `${indent}}`,
        `${indent}writer.byte(0x5D)`,
      ];
    }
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
    const { key, value, optional } = field;
    const member = `value.${swiftIdent(field.name)}`;
    const indent = optional ? "            " : "        ";
    if (optional) lines.push(`        if let fieldValue = ${member} {`);
    if (field.checkFirst) lines.push(`${indent}if !first { writer.byte(0x2C) }`);
    if (field.markWritten) lines.push(`${indent}first = false`);
    if (value.kind === "literal") {
      lines.push(`${indent}writer.raw(${swiftRawStringLiteral(value.json)})`);
      continue;
    }
    lines.push(`${indent}writer.raw(${swiftRawStringLiteral(key)})`);
    lines.push(...emitWireWriteValue(optional ? "fieldValue" : member, value, indent));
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
