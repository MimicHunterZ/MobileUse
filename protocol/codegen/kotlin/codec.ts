import type {
  FieldType,
  GenerationPlan,
  ObjectPlan,
  PlanType,
  StreamPlan,
  StreamValue,
  ValueTreeCodec,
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

function emitValueTreeCodec(
  { typeName, operation, variants }: ValueTreeCodec,
  receiver: string,
): string[] {
  const lines: string[] = [];
  switch (operation) {
    case "decode":
      lines.push(
        `    internal fun ${receiver}decode${typeName}(value: JsonValue): ${typeName} = DeepRecursiveFunction<JsonValue, ${typeName}> { node ->`,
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
      );
      if (typeName === "ExtValue")
        lines.push(
          "",
          `    internal fun ${receiver}decodeHostExtensions(value: JsonValue): HostExtensions {`,
          '        val obj = value.asObject("HostExtensions")',
          "        return HostExtensions.build {",
          "            for ((k, v) in obj.entries) {",
          "                put(k, decodeExtValue(v))",
          "            }",
          "        }",
          "    }",
        );
      break;
    case "encode":
      lines.push(
        `    internal fun ${receiver}encode${typeName}(value: ${typeName}): JsonValue = DeepRecursiveFunction<${typeName}, JsonValue> { node ->`,
        "        when (node) {",
        `            ${typeName}.Null -> JsonNull`,
        `            is ${typeName}.Bool -> JsonBool(node.value)`,
        `            is ${typeName}.Int -> JsonNumber.of(node.value)`,
        `            is ${typeName}.Double -> JsonNumber.of(node.value)`,
        `            is ${typeName}.String -> JsonString(node.value)`,
        `            is ${typeName}.Array -> JsonArray(node.items.map { callRecursive(it) })`,
        `            is ${typeName}.Object -> JsonObject(node.entries.mapValues { (_, v) -> callRecursive(v) })`,
        ...variants.map(
          ([tag, name]) => `            is EvalData.${tag} -> encode${name}(node.value)`,
        ),
        "        }",
        "    }(value)",
      );
      if (typeName === "ExtValue")
        lines.push(
          "",
          `    internal fun ${receiver}encodeHostExtensions(value: HostExtensions): JsonObject =`,
          "        JsonObject(value.entries.mapValues { (_, v) -> encodeExtValue(v) })",
        );
      break;
    case "write":
      lines.push(
        `    internal fun write${typeName}(value: ${typeName}, writer: JsonStreamWriter) {`,
        `        DeepRecursiveFunction<${typeName}, Unit> { node ->`,
        "            when (node) {",
        `                ${typeName}.Null -> writer.raw("null")`,
        `                is ${typeName}.Bool -> writer.bool(node.value)`,
        `                is ${typeName}.Int -> writer.long(node.value)`,
        `                is ${typeName}.Double -> writer.double(node.value)`,
        `                is ${typeName}.String -> writer.string(node.value)`,
        `                is ${typeName}.Array -> writer.array(node.items) { callRecursive(it) }`,
        `                is ${typeName}.Object -> writer.jsonObject(node.entries, escapeUnpaired = false) {`,
        "                    callRecursive(it)",
        "                }",
        ...variants.map(
          ([tag, name]) => `                is EvalData.${tag} -> write${name}(node.value, writer)`,
        ),
        "            }",
        "        }(value)",
        "    }",
      );
      if (typeName === "ExtValue")
        lines.push(
          "",
          "    internal fun writeHostExtensions(value: HostExtensions, writer: JsonStreamWriter) {",
          "        writer.jsonObject(value.entries, escapeUnpaired = false) { writeExtValue(it, writer) }",
          "    }",
        );
      break;
  }
  return lines;
}

function emitObjectEncoder(def: ObjectPlan, signature: string): string[] {
  const lines: string[] = [];
  if (!def.nonLiteralFields.length) {
    lines.push(
      `${signature}(@Suppress("UNUSED_PARAMETER") value: ${def.name}): JsonObject = JsonObject(mapOf(`,
    );
    for (const lf of def.literalFields) {
      lines.push(`        "${lf.name}" to JsonString("${lf.literalString}"),`);
    }
    lines.push("    ))");
  } else {
    lines.push(`${signature}(value: ${def.name}): JsonObject = jsonObject { map ->`);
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
    lines.push("    }");
  }
  return lines;
}

function streamValue(type: StreamValue, expr: string): string {
  switch (type.kind) {
    case "boolean":
      return `writer.bool(${expr})`;
    case "int64":
      return `writer.long(${expr})`;
    case "hostExtensions":
      return `writeHostExtensions(${expr}, writer)`;
    case "evalData":
      return `writeEvalData(${expr}, writer)`;
    case "stringEnum":
      return `writer.string(${expr}.wireValue)`;
    case "object":
      return `write${type.name}(${expr}, writer)`;
    case "array":
      return `writer.array(${expr}) { ${streamValue(type.item, "it")} }`;
    case "forest":
      return `writer.writeForest(${expr}, { it.${kotlinIdent(type.children)} }, ${kotlinStringLiteral(type.prefix)}, ::write${type.name}Header)`;
    case "string":
    case "int":
    case "double":
    case "jsonValue":
    case "jsonObject":
      return `writer.${type.kind}(${expr})`;
  }
}

function emitStreamFn(typeName: string, plan: StreamPlan): string[] {
  const fnName = plan.headerOnly ? `write${typeName}Header` : `write${typeName}`;
  const unusedParam = plan.fields.every((f) => f.value.kind === "literal")
    ? '@Suppress("UNUSED_PARAMETER") '
    : "";
  const lines = [
    `    internal fun ${fnName}(${unusedParam}value: ${typeName}, writer: JsonStreamWriter) {`,
  ];
  if (!plan.inlineOpening) lines.push("        writer.byte(0x7B)");
  for (const { name, key, value, write } of plan.fields) {
    const member = `value.${kotlinIdent(name)}`;
    if (value.kind === "literal" && isAscii(value.json)) {
      lines.push(`        writer.${write}(${kotlinStringLiteral(value.json)})`);
    } else if (write === "optional" && value.kind !== "literal") {
      const call = `writer.optional(${kotlinStringLiteral(key)}, ${member})`;
      if (value.kind === "array" || value.kind === "forest") {
        lines.push(
          `        ${call} { field ->`,
          `            ${streamValue(value, "field")}`,
          "        }",
        );
      } else {
        lines.push(`        ${call} { ${streamValue(value, "it")} }`);
      }
    } else {
      lines.push(`        writer.${write}(${kotlinStringLiteral(key)})`);
      lines.push(
        value.kind === "literal"
          ? `        writer.string(${kotlinStringLiteral(value.text)})`
          : `        ${streamValue(value, member)}`,
      );
    }
  }
  if (!plan.headerOnly) lines.push("        writer.byte(0x7D)");
  lines.push("    }");
  return lines;
}

function emitWireEncoder(def: PlanType, receiver: string): string[] {
  const signature = `    internal fun ${receiver}encode${def.name}`;
  if (def.kind === "object") return emitObjectEncoder(def, signature);
  if (def.kind === "stringEnum")
    return [`${signature}(value: ${def.name}): JsonValue = JsonString(value.wireValue)`];
  return [
    `${signature}(value: ${def.name}): JsonObject = when (value) {`,
    ...def.variants.map((v) => `        is ${v.memberName} -> encode${v.memberName}(value)`),
    "    }",
  ];
}

export function emitWireCodecs(plan: GenerationPlan, target: "sdk" | "test"): string[] {
  const receiver = target === "test" ? "GeneratedWireCodec." : "";
  const lines: string[] = [];
  for (const codec of plan.transport.android.valueTrees[target]) {
    lines.push(...emitValueTreeCodec(codec, receiver), "");
  }
  for (const { def, encode, decode } of plan.transport.android[target]) {
    if (encode) {
      lines.push(...emitWireEncoder(def, receiver), "");
    }
    if (decode) {
      lines.push(...emitKotlinTypeDecoder(def, { ...TRANSPORT_DECODE_TARGET, receiver }), "");
    }
    if (target === "test" || !plan.streamable.has(def.name)) continue;
    if (def.kind === "object" && def.stream) {
      lines.push(...emitStreamFn(def.name, def.stream), "");
    }
    if (def.kind === "discriminatedUnion") {
      lines.push(
        `    internal fun write${def.name}(value: ${def.name}, writer: JsonStreamWriter) {`,
        "        when (value) {",
        ...def.variants.map(
          (v) => `            is ${v.memberName} -> write${v.memberName}(value, writer)`,
        ),
        "        }",
        "    }",
        "",
      );
    }
  }
  return lines;
}
