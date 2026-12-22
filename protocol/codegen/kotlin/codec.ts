import type {
  DiscriminatedUnionDef,
  EvalDataPlan,
  FieldPlan,
  FieldType,
  ObjectPlan,
  ShapeUnionPlan,
  StreamPlan,
  StreamValue,
  StringEnumDef,
} from "../plan.ts";
import { emitKotlinTypeDecoder, TRANSPORT_DECODE_TARGET } from "./decode.ts";
import { kotlinIdent, kotlinStringLiteral } from "./types.ts";

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

function wireEncodeExpr(expr: string, type: FieldType): string {
  switch (type.kind) {
    case "string":
      return `JsonString(${expr})`;
    case "boolean":
      return `JsonBool(${expr})`;
    case "int":
    case "int64":
    case "double":
      return `JsonNumber.of(${expr})`;
    case "jsonValue":
      return expr;
    case "jsonObject":
      return `JsonObject(${expr})`;
    case "hostExtensions":
      return `encodeHostExtensions(${expr})`;
    case "evalData":
      return `encodeEvalData(${expr})`;
    case "ref":
      return `encode${type.name}(${expr})`;
    case "array":
      return `JsonArray(${expr}.map { item -> ${wireEncodeExpr("item", type.item)} })`;
  }
}

function emitKotlinValueTreeCodec(
  typeName: string,
  extraEncodeArms: readonly string[],
  extraWriteArms: readonly string[],
  streamable: boolean,
): string[] {
  const lines: string[] = [
    `    internal fun decode${typeName}(value: JsonValue): ${typeName} = DeepRecursiveFunction<JsonValue, ${typeName}> { node ->`,
    "        when (node) {",
    `            JsonNull -> ${typeName}.Null`,
    `            is JsonBool -> ${typeName}.Bool(node.value)`,
    "            is JsonNumber -> {",
    "                if (!node.raw.contains('.') && !node.raw.contains('e') && !node.raw.contains('E')) {",
    "                    try {",
    `                        ${typeName}.Int(node.toLong())`,
    "                    } catch (_: ArithmeticException) {",
    `                        ${typeName}.Double(node.toDouble())`,
    "                    }",
    "                } else {",
    `                    ${typeName}.Double(node.toDouble())`,
    "                }",
    "            }",
    `            is JsonString -> ${typeName}.String(node.value)`,
    `            is JsonArray -> ${typeName}.Array(node.items.map { callRecursive(it) })`,
    `            is JsonObject -> ${typeName}.Object(node.entries.mapValues { (_, v) -> callRecursive(v) })`,
    "        }",
    "    }(value)",
    "",
    `    internal fun encode${typeName}(value: ${typeName}): JsonValue = DeepRecursiveFunction<${typeName}, JsonValue> { node ->`,
    "        when (node) {",
    `            ${typeName}.Null -> JsonNull`,
    `            is ${typeName}.Bool -> JsonBool(node.value)`,
    `            is ${typeName}.Int -> JsonNumber.of(node.value)`,
    `            is ${typeName}.Double -> JsonNumber.of(node.value)`,
    `            is ${typeName}.String -> JsonString(node.value)`,
    `            is ${typeName}.Array -> JsonArray(node.items.map { callRecursive(it) })`,
    `            is ${typeName}.Object -> JsonObject(node.entries.mapValues { (_, v) -> callRecursive(v) })`,
    ...extraEncodeArms,
    "        }",
    "    }(value)",
  ];
  if (streamable) {
    lines.push(
      "",
      `    internal fun write${typeName}(value: ${typeName}, writer: JsonStreamWriter) {`,
      `        DeepRecursiveFunction<${typeName}, Unit> { node ->`,
      "            when (node) {",
      `                ${typeName}.Null -> writer.raw("null")`,
      `                is ${typeName}.Bool -> writer.bool(node.value)`,
      `                is ${typeName}.Int -> writer.long(node.value)`,
      `                is ${typeName}.Double -> writer.double(node.value)`,
      `                is ${typeName}.String -> writer.string(node.value)`,
      `                is ${typeName}.Array -> {`,
      "                    writer.byte(0x5B)",
      "                    for (i in node.items.indices) {",
      "                        if (i > 0) writer.byte(0x2C)",
      "                        callRecursive(node.items[i])",
      "                    }",
      "                    writer.byte(0x5D)",
      "                }",
      `                is ${typeName}.Object -> {`,
      "                    writer.byte(0x7B)",
      "                    var first = true",
      "                    for ((k, v) in node.entries) {",
      "                        if (!first) writer.byte(0x2C)",
      "                        first = false",
      "                        writer.string(k)",
      "                        writer.byte(0x3A)",
      "                        callRecursive(v)",
      "                    }",
      "                    writer.byte(0x7D)",
      "                }",
      ...extraWriteArms,
      "            }",
      "        }(value)",
      "    }",
    );
  }
  return lines;
}

export function emitTransportHostExtensionsCodec(streamable: boolean): string[] {
  const lines = emitKotlinValueTreeCodec("ExtValue", [], [], streamable);
  lines.push(
    "",
    "    internal fun decodeHostExtensions(value: JsonValue): HostExtensions {",
    '        val obj = JsonCodec.asObject(value, "HostExtensions")',
    "        return HostExtensions.build {",
    "            for ((k, v) in obj.entries) {",
    "                put(k, decodeExtValue(v))",
    "            }",
    "        }",
    "    }",
    "",
    "    internal fun encodeHostExtensions(value: HostExtensions): JsonObject =",
    "        JsonObject(value.entries.mapValues { (_, v) -> encodeExtValue(v) })",
  );
  if (streamable) {
    lines.push(
      "",
      "    internal fun writeHostExtensions(value: HostExtensions, writer: JsonStreamWriter) {",
      "        writer.byte(0x7B)",
      "        var first = true",
      "        for ((k, v) in value.entries) {",
      "            if (!first) writer.byte(0x2C)",
      "            first = false",
      "            writer.string(k)",
      "            writer.byte(0x3A)",
      "            writeExtValue(v, writer)",
      "        }",
      "        writer.byte(0x7D)",
      "    }",
    );
  }
  return lines;
}

export function emitTransportEvalDataCodec(plan: EvalDataPlan, streamable: boolean): string[] {
  const extraEncodeArms: string[] = [];
  const extraWriteArms: string[] = [];
  if (plan.handleType) {
    extraEncodeArms.push(`            is EvalData.Handle -> encode${plan.handleType}(node.value)`);
    extraWriteArms.push(
      `                is EvalData.Handle -> write${plan.handleType}(node.value, writer)`,
    );
  }
  if (plan.summaryType) {
    extraEncodeArms.push(
      `            is EvalData.Summary -> encode${plan.summaryType}(node.value)`,
    );
    extraWriteArms.push(
      `                is EvalData.Summary -> write${plan.summaryType}(node.value, writer)`,
    );
  }
  return emitKotlinValueTreeCodec("EvalData", extraEncodeArms, extraWriteArms, streamable);
}

export function emitWireStringEnumCodec(def: StringEnumDef): string[] {
  return [
    `    internal fun encode${def.name}(value: ${def.name}): JsonValue = JsonString(value.wireValue)`,
    "",
    ...emitKotlinTypeDecoder(def, TRANSPORT_DECODE_TARGET),
  ];
}

export function emitWireObjectCodec(def: ObjectPlan): string[] {
  const fieldByName = new Map(def.fields.map((f) => [f.name, f]));
  const { nonLiteralFields, literalFields } = def;
  const lines: string[] = [];

  if (nonLiteralFields.length === 0) {
    lines.push(
      `    internal fun encode${def.name}(@Suppress("UNUSED_PARAMETER") value: ${def.name}): JsonObject = JsonObject(mapOf(`,
    );
    for (const lf of literalFields) {
      lines.push(`        "${lf.name}" to JsonString("${lf.literalString}"),`);
    }
    lines.push("    ))");
  } else {
    lines.push(`    internal fun encode${def.name}(value: ${def.name}): JsonObject {`);
    lines.push("        val map = LinkedHashMap<String, JsonValue>()");
    for (const f of def.fields) {
      if (f.literalString !== undefined) {
        lines.push(`        map["${f.name}"] = JsonString("${f.literalString}")`);
      } else if (f.optional) {
        lines.push(
          `        value.${kotlinIdent(f.name)}?.let { map["${f.name}"] = ${wireEncodeExpr("it", f.type)} }`,
        );
      } else {
        lines.push(
          `        map["${f.name}"] = ${wireEncodeExpr(`value.${kotlinIdent(f.name)}`, f.type)}`,
        );
      }
    }
    lines.push("        return JsonObject(map)");
    lines.push("    }");
  }

  if (def.stream) {
    lines.push(...emitStreamFn(def.name, def.stream, fieldByName));
  }

  lines.push("", ...emitKotlinTypeDecoder(def, TRANSPORT_DECODE_TARGET));
  return lines;
}

function emitWireWriteValue(
  expr: string,
  type: StreamValue,
  fieldType: FieldType,
  indent: string,
  depth = 0,
): string[] {
  switch (type.kind) {
    case "string":
      return [`${indent}writer.string(${expr})`];
    case "boolean":
      return [`${indent}writer.bool(${expr})`];
    case "int":
      return [`${indent}writer.int(${expr})`];
    case "int64":
      return [`${indent}writer.long(${expr})`];
    case "double":
      return [`${indent}writer.double(${expr})`];
    case "jsonValue":
      return [`${indent}writer.jsonValue(${expr})`];
    case "jsonObject":
      return [`${indent}writer.jsonObject(${expr})`];
    case "hostExtensions":
      return [`${indent}writeHostExtensions(${expr}, writer)`];
    case "evalData":
      return [`${indent}writeEvalData(${expr}, writer)`];
    case "stringEnum":
      return [`${indent}writer.string(${expr}.wireValue)`];
    case "object": {
      if (fieldType.kind !== "ref") {
        throw new Error(`Expected ref fieldType for streamable object, got ${fieldType.kind}`);
      }
      return [`${indent}write${fieldType.name}(${expr}, writer)`];
    }
    case "forest": {
      if (fieldType.kind !== "array" || fieldType.item.kind !== "ref") {
        throw new Error("Expected array of ref for forest");
      }
      const itemName = fieldType.item.name;
      return [
        `${indent}writer.writeForest(${expr}, { it.${kotlinIdent(type.children)} }, ${kotlinStringLiteral(type.prefix)}) { w, item ->`,
        `${indent}    write${itemName}Header(item, w)`,
        `${indent}}`,
      ];
    }
    case "array": {
      if (fieldType.kind !== "array") {
        throw new Error(`Expected array fieldType, got ${fieldType.kind}`);
      }
      const idxVar = depth === 0 ? "i" : `i${depth}`;
      return [
        `${indent}writer.byte(0x5B)`,
        `${indent}for (${idxVar} in ${expr}.indices) {`,
        `${indent}    if (${idxVar} > 0) writer.byte(0x2C)`,
        ...emitWireWriteValue(
          `${expr}[${idxVar}]`,
          type.item,
          fieldType.item,
          `${indent}    `,
          depth + 1,
        ),
        `${indent}}`,
        `${indent}writer.byte(0x5D)`,
      ];
    }
  }
}

function emitStreamFn(
  typeName: string,
  plan: StreamPlan,
  fieldByName: ReadonlyMap<string, FieldPlan>,
): string[] {
  const fnName = plan.headerOnly ? `write${typeName}Header` : `write${typeName}`;
  const unusedParam = plan.fields.every((f) => f.value.kind === "literal")
    ? '@Suppress("UNUSED_PARAMETER") '
    : "";
  const lines = [
    "",
    `    internal fun ${fnName}(${unusedParam}value: ${typeName}, writer: JsonStreamWriter) {`,
  ];
  if (plan.opening !== "inline") lines.push("        writer.byte(0x7B)");
  if (plan.opening === "trackFirst") lines.push("        var first = true");
  for (const field of plan.fields) {
    const { key, value, optional } = field;
    const member = `value.${kotlinIdent(field.name)}`;
    const indent = optional ? "            " : "        ";
    if (optional) lines.push(`        ${member}?.let { fieldValue ->`);
    if (field.checkFirst) lines.push(`${indent}if (!first) writer.byte(0x2C)`);
    if (field.markWritten) lines.push(`${indent}first = false`);
    if (value.kind === "literal") {
      if (isAscii(value.json)) {
        lines.push(`${indent}writer.raw(${kotlinStringLiteral(value.json)})`);
      } else {
        lines.push(`${indent}writer.raw(${kotlinStringLiteral(key)})`);
        lines.push(`${indent}writer.string(${kotlinStringLiteral(value.text)})`);
      }
      continue;
    }
    const fieldPlan = fieldByName.get(field.name);
    if (!fieldPlan) throw new Error(`Missing field plan for ${typeName}.${field.name}`);
    lines.push(`${indent}writer.raw(${kotlinStringLiteral(key)})`);
    lines.push(
      ...emitWireWriteValue(optional ? "fieldValue" : member, value, fieldPlan.type, indent),
    );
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
    `    internal fun encode${def.name}(value: ${def.name}): JsonObject = when (value) {`,
    ...def.variants.map((v) => `        is ${v.memberName} -> encode${v.memberName}(value)`),
    "    }",
    "",
    ...emitKotlinTypeDecoder(def, TRANSPORT_DECODE_TARGET),
  ];
  if (isStreamable) {
    lines.push(
      "",
      `    internal fun write${def.name}(value: ${def.name}, writer: JsonStreamWriter) {`,
      "        when (value) {",
      ...def.variants.map(
        (v) => `            is ${v.memberName} -> write${v.memberName}(value, writer)`,
      ),
      "        }",
      "    }",
    );
  }
  return lines;
}

export function emitWireShapeUnionCodec(def: ShapeUnionPlan): string[] {
  return [
    `    internal fun encode${def.name}(value: ${def.name}): JsonObject = when (value) {`,
    ...def.variants.map((v) => `        is ${v.memberName} -> encode${v.memberName}(value)`),
    "    }",
    "",
    ...emitKotlinTypeDecoder(def, TRANSPORT_DECODE_TARGET),
  ];
}
