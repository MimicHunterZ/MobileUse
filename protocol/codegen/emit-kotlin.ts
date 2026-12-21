import type {
  DiscriminatedUnionDef,
  EvalDataPlan,
  FieldPlan,
  FieldType,
  GenerationPlan,
  ObjectPlan,
  ProtocolConstants,
  ShapeUnionPlan,
  StreamPlan,
  StreamValue,
  StringEnumDef,
} from "./plan.ts";

const KOTLIN_KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
]);

const INTERNAL_CONSTRUCTOR_TYPES = new Set([
  "RpcError",
  "RpcEvent",
  "RpcRequest",
  "RpcSuccessResponse",
]);

const INTERNAL_FIELDS = new Map<string, ReadonlySet<string>>([
  ["RpcEvent", new Set(["params"])],
  ["RpcRequest", new Set(["params"])],
]);

function kotlinIdent(name: string): string {
  return KOTLIN_KEYWORDS.has(name) ? `\`${name}\`` : name;
}

function toEnumIdentifier(wireValue: string): string {
  // Convert camelCase / snake_case / UPPER_SNAKE to UPPER_SNAKE_CASE
  return wireValue
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toUpperCase();
}

function kotlinType(type: FieldType, optional: boolean): string {
  let base: string;
  switch (type.kind) {
    case "string":
      base = "String";
      break;
    case "boolean":
      base = "Boolean";
      break;
    case "int":
      base = "Int";
      break;
    case "int64":
      base = "Long";
      break;
    case "double":
      base = "Double";
      break;
    case "jsonValue":
      base = "JsonValue";
      break;
    case "jsonObject":
      base = "Map<String, JsonValue>";
      break;
    case "hostExtensions":
      base = "HostExtensions";
      break;
    case "evalData":
      base = "EvalData";
      break;
    case "ref":
      base = type.name;
      break;
    case "array":
      base = `List<${kotlinType(type.item, false)}>`;
      break;
  }
  return optional ? `${base}?` : base;
}

function encodeExpr(expr: string, type: FieldType): string {
  switch (type.kind) {
    case "string":
      return `JsonString(${expr})`;
    case "boolean":
      return `JsonBool(${expr})`;
    case "int":
      return `JsonNumber.of(${expr})`;
    case "int64":
      return `JsonNumber.of(${expr})`;
    case "double":
      return `JsonNumber.of(${expr})`;
    case "jsonValue":
      return expr;
    case "jsonObject":
      return `JsonObject(${expr})`;
    case "hostExtensions":
      return `${expr}.toJson()`;
    case "evalData":
      return `${expr}.toJson()`;
    case "ref":
      return `${expr}.toJson()`;
    case "array":
      return `JsonArray(${expr}.map { item -> ${encodeExpr("item", type.item)} })`;
  }
}

function decodeExpr(expr: string, type: FieldType, fieldLabel: string): string {
  switch (type.kind) {
    case "string":
      return `JsonCodec.asString(${expr}, "${fieldLabel}")`;
    case "boolean":
      return `JsonCodec.asBoolean(${expr}, "${fieldLabel}")`;
    case "int":
      return `JsonCodec.asInt(${expr}, "${fieldLabel}")`;
    case "int64":
      return `JsonCodec.asLong(${expr}, "${fieldLabel}")`;
    case "double":
      return `JsonCodec.asDouble(${expr}, "${fieldLabel}")`;
    case "jsonValue":
      return expr;
    case "jsonObject":
      return `JsonCodec.asObject(${expr}, "${fieldLabel}").entries`;
    case "hostExtensions":
      return `HostExtensions.fromJson(${expr})`;
    case "evalData":
      return `EvalData.fromJson(${expr})`;
    case "ref":
      return `${type.name}.fromJson(${expr})`;
    case "array":
      return `JsonCodec.asArray(${expr}, "${fieldLabel}").items.map { item -> ${decodeExpr("item", type.item, `${fieldLabel}[]`)} }`;
  }
}

export function emitKotlin(
  {
    types: defs,
    streamable,
    rpcSuccessEnvelope,
    flutterPayload,
    hostExtensions,
    evalData,
  }: GenerationPlan,
  constants: ProtocolConstants,
): string {
  // Track which sealed interfaces each object or union implements
  const superInterfaces = new Map<string, string[]>();
  const addSuper = (child: string, parent: string) => {
    const list = superInterfaces.get(child) ?? [];
    if (!list.includes(parent)) {
      list.push(parent);
      superInterfaces.set(child, list);
    }
  };

  for (const def of defs) {
    if (def.kind === "discriminatedUnion") {
      for (const v of def.variants) {
        addSuper(v.memberName, def.name);
      }
    } else if (def.kind === "shapeUnion") {
      for (const v of def.variants) {
        addSuper(v.memberName, def.name);
      }
    }
  }

  // If all members of union A are also members of union B, let A extend B and drop duplicate B on members
  const unionMembers = new Map<string, Set<string>>();
  for (const def of defs) {
    if (def.kind === "shapeUnion") {
      unionMembers.set(def.name, new Set(def.variants.map((v) => v.memberName)));
    }
  }
  for (const [subName, subSet] of unionMembers) {
    for (const [supName, supSet] of unionMembers) {
      if (subName === supName || subSet.size >= supSet.size) continue;
      if ([...subSet].every((m) => supSet.has(m))) {
        addSuper(subName, supName);
        for (const m of subSet) {
          const list = superInterfaces.get(m);
          if (list) {
            superInterfaces.set(
              m,
              list.filter((p) => p !== supName),
            );
          }
        }
      }
    }
  }

  const lines: string[] = [
    "// DO NOT EDIT — generated by protocol/codegen/generate.ts from protocol/schema",
    '@file:Suppress("UNUSED", "REDUNDANT_VISIBILITY_MODIFIER")',
    "",
    "package io.github.mimichunterz.mobileuse.protocol",
    "",
    "public object ProtocolConstants {",
    `    public const val PROTOCOL_VERSION: Int = ${constants.protocolVersion}`,
    `    public const val MAX_FRAME_BYTES: Int = ${constants.maxFrameBytes}`,
    `    public const val IOS_SIMULATOR_PORT_START: Int = ${constants.iosSimulatorPortStart}`,
    `    public const val IOS_SIMULATOR_PORT_END: Int = ${constants.iosSimulatorPortEnd}`,
    `    public const val IOS_EVAL_WORKER_THREAD_NAME: String = ${JSON.stringify(constants.iosEvalWorkerThreadName)}`,
    "}",
    "",
    "public object ProtocolMethods {",
    ...Object.entries(constants.methods).map(
      ([name, value]) => `    public const val ${name}: String = "${value}"`,
    ),
    "}",
    "",
  ];

  if (hostExtensions) {
    lines.push(...emitHostExtensions(streamable.has("RawNode")), "");
  }

  if (evalData) {
    lines.push(...emitEvalData(evalData, streamable.has("EvalValue")), "");
  }

  for (const def of defs) {
    switch (def.kind) {
      case "stringEnum":
        lines.push(...emitStringEnum(def), "");
        break;
      case "object":
        lines.push(...emitObject(def, superInterfaces.get(def.name) ?? []), "");
        break;
      case "discriminatedUnion":
        lines.push(
          ...emitDiscriminatedUnion(def, superInterfaces.get(def.name) ?? [], streamable),
          "",
        );
        break;
      case "shapeUnion":
        lines.push(...emitShapeUnion(def, superInterfaces.get(def.name) ?? []), "");
        break;
    }
  }

  for (const name of constants.responses) {
    lines.push(
      `public fun ${name}.asResponse(id: String): RpcSuccessResponse = RpcSuccessResponse(id, toJson())`,
      "",
    );
  }

  for (const { method, params } of constants.events) {
    lines.push(
      `public fun ${params}.asEvent(): RpcEvent = RpcEvent(ProtocolMethods.${method}, toJson().entries)`,
      "",
    );
  }

  if (flutterPayload) {
    const { fields, node } = flutterPayload;
    const nested = node.filter((f) => f.name !== "parentId");
    lines.push(
      "public class FlutterSnapshotPayload private constructor(",
      ...fields.map(
        (f) =>
          `    public val ${f.name}: ${f.name === "nodes" ? "List<RawNode>" : kotlinType(f.type, f.optional)},`,
      ),
      ") {",
      "    public companion object {",
      `        public const val CHANNEL = "${constants.flutter.channel}"`,
      `        public const val METHOD = "${constants.flutter.snapshot}"`,
      `        public const val READY = "${constants.flutter.ready}"`,
      `        private val nodeKeys = setOf(${nested.map((f) => JSON.stringify(f.name)).join(", ")})`,
      "",
      "        public fun decode(json: String, checkActive: () -> Unit): FlutterSnapshotPayload {",
      '            val obj = JsonCodec.asObject(JsonCodec.parse(json), "FlutterSnapshot")',
      ...fields.flatMap((f) => [
        "            checkActive()",
        `            val ${f.name} = ${emitFieldDecode("FlutterSnapshot", f, "decodeNode")}`,
      ]),
      `            return FlutterSnapshotPayload(${fields.map((f) => f.name).join(", ")})`,
      "        }",
      "",
      "        private fun decodeNode(value: JsonValue): RawNode {",
      '            val obj = JsonCodec.asObject(value, "FlutterSnapshotNode")',
      '            if (!nodeKeys.containsAll(obj.entries.keys)) throw ProtocolDecodeException("Invalid Flutter node field")',
      "            return RawNode(",
      ...nested.map(
        (f) =>
          `                ${f.name} = ${emitFieldDecode("FlutterSnapshotNode", f, "decodeNode")},`,
      ),
      "            )",
      "        }",
      "    }",
      "}",
      "",
    );
  }

  if (rpcSuccessEnvelope) {
    lines.push(
      "internal fun encodeRpcSuccessResponse(",
      "    id: String,",
      "    capacity: Int = 65536,",
      "    checkCancelled: (() -> Unit)? = null,",
      "    result: UiGetTreeResult,",
      "): ByteArray {",
      "    val writer = JsonStreamWriter(capacity, checkCancelled)",
      `    writer.raw(${JSON.stringify(`{"${rpcSuccessEnvelope.idField}":`)})`,
      "    writer.string(id)",
      `    writer.raw(${JSON.stringify(`,"${rpcSuccessEnvelope.resultField}":`)})`,
      "    result.writeJson(writer)",
      "    writer.byte(0x7D)",
      "    return writer.toByteArray()",
      "}",
      "",
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function emitHostExtensions(streamable: boolean): string[] {
  const lines: string[] = [
    "public sealed interface ExtValue {",
    "    public data object Null : ExtValue",
    "    public data class Bool(public val value: Boolean) : ExtValue",
    "    public data class Int(public val value: Long) : ExtValue",
    "    public data class Double(public val value: kotlin.Double) : ExtValue {",
    "        init {",
    '            require(value.isFinite()) { "ExtValue.Double must be finite: $value" }',
    "        }",
    "    }",
    "    public data class String(public val value: kotlin.String) : ExtValue",
    "    public data class Array(public val items: List<ExtValue>) : ExtValue",
    "    public data class Object(public val entries: Map<kotlin.String, ExtValue>) : ExtValue",
    "",
    "    public companion object {",
    "        internal fun fromJson(value: JsonValue): ExtValue = DeepRecursiveFunction<JsonValue, ExtValue> { node ->",
    "            when (node) {",
    "                JsonNull -> Null",
    "                is JsonBool -> Bool(node.value)",
    "                is JsonNumber -> {",
    "                    if (!node.raw.contains('.') && !node.raw.contains('e') && !node.raw.contains('E')) {",
    "                        try {",
    "                            Int(node.toLong())",
    "                        } catch (_: ArithmeticException) {",
    "                            Double(node.toDouble())",
    "                        }",
    "                    } else {",
    "                        Double(node.toDouble())",
    "                    }",
    "                }",
    "                is JsonString -> String(node.value)",
    "                is JsonArray -> Array(node.items.map { callRecursive(it) })",
    "                is JsonObject -> Object(node.entries.mapValues { (_, v) -> callRecursive(v) })",
    "            }",
    "        }(value)",
    "    }",
    "}",
    "",
    "internal fun ExtValue.toJson(): JsonValue = DeepRecursiveFunction<ExtValue, JsonValue> { node ->",
    "    when (node) {",
    "        ExtValue.Null -> JsonNull",
    "        is ExtValue.Bool -> JsonBool(node.value)",
    "        is ExtValue.Int -> JsonNumber.of(node.value)",
    "        is ExtValue.Double -> JsonNumber.of(node.value)",
    "        is ExtValue.String -> JsonString(node.value)",
    "        is ExtValue.Array -> JsonArray(node.items.map { callRecursive(it) })",
    "        is ExtValue.Object -> JsonObject(node.entries.mapValues { (_, v) -> callRecursive(v) })",
    "    }",
    "}(this)",
  ];
  if (streamable) {
    lines.push(
      "",
      "internal fun ExtValue.writeJson(writer: JsonStreamWriter) {",
      "    DeepRecursiveFunction<ExtValue, Unit> { node ->",
      "        when (node) {",
      '            ExtValue.Null -> writer.raw("null")',
      "            is ExtValue.Bool -> writer.bool(node.value)",
      "            is ExtValue.Int -> writer.long(node.value)",
      "            is ExtValue.Double -> writer.double(node.value)",
      "            is ExtValue.String -> writer.string(node.value)",
      "            is ExtValue.Array -> {",
      "                writer.byte(0x5B)",
      "                for (i in node.items.indices) {",
      "                    if (i > 0) writer.byte(0x2C)",
      "                    callRecursive(node.items[i])",
      "                }",
      "                writer.byte(0x5D)",
      "            }",
      "            is ExtValue.Object -> {",
      "                writer.byte(0x7B)",
      "                var first = true",
      "                for ((k, v) in node.entries) {",
      "                    if (!first) writer.byte(0x2C)",
      "                    first = false",
      "                    writer.string(k)",
      "                    writer.byte(0x3A)",
      "                    callRecursive(v)",
      "                }",
      "                writer.byte(0x7D)",
      "            }",
      "        }",
      "    }(this)",
      "}",
    );
  }
  lines.push(
    "",
    "public class HostExtensions private constructor(",
    "    public val entries: Map<String, ExtValue>,",
    ") {",
    "    public fun isEmpty(): Boolean = entries.isEmpty()",
    "",
    "    override fun equals(other: Any?): Boolean =",
    "        this === other || (other is HostExtensions && entries == other.entries)",
    "",
    "    override fun hashCode(): Int = entries.hashCode()",
    "",
    '    override fun toString(): String = "HostExtensions($entries)"',
    "",
    "    internal fun toJson(): JsonObject = JsonObject(entries.mapValues { (_, v) -> v.toJson() })",
  );
  if (streamable) {
    lines.push(
      "",
      "    internal fun writeJson(writer: JsonStreamWriter) {",
      "        writer.byte(0x7B)",
      "        var first = true",
      "        for ((k, v) in entries) {",
      "            if (!first) writer.byte(0x2C)",
      "            first = false",
      "            writer.string(k)",
      "            writer.byte(0x3A)",
      "            v.writeJson(writer)",
      "        }",
      "        writer.byte(0x7D)",
      "    }",
    );
  }
  lines.push(
    "",
    "    public class Builder {",
    "        private val map = LinkedHashMap<String, ExtValue>()",
    "",
    "        public fun put(key: String, value: ExtValue): Builder {",
    "            map[key] = value",
    "            return this",
    "        }",
    "",
    "        public fun put(key: String, value: String): Builder = put(key, ExtValue.String(value))",
    "",
    "        public fun put(key: String, value: Boolean): Builder = put(key, ExtValue.Bool(value))",
    "",
    "        public fun put(key: String, value: Int): Builder = put(key, ExtValue.Int(value.toLong()))",
    "",
    "        public fun put(key: String, value: Long): Builder = put(key, ExtValue.Int(value))",
    "",
    "        public fun put(key: String, value: Double): Builder = put(key, ExtValue.Double(value))",
    "",
    "        public fun putNull(key: String): Builder = put(key, ExtValue.Null)",
    "",
    "        public fun putArray(key: String, items: List<ExtValue>): Builder =",
    "            put(key, ExtValue.Array(java.util.Collections.unmodifiableList(ArrayList(items))))",
    "",
    "        public fun putObject(key: String, block: Builder.() -> Unit): Builder =",
    "            put(key, ExtValue.Object(Builder().apply(block).toUnmodifiableEntries()))",
    "",
    "        public fun isEmpty(): Boolean = map.isEmpty()",
    "",
    "        private fun toUnmodifiableEntries(): Map<String, ExtValue> =",
    "            java.util.Collections.unmodifiableMap(LinkedHashMap(map))",
    "",
    "        public fun build(): HostExtensions = HostExtensions(toUnmodifiableEntries())",
    "",
    "        public fun buildOrNull(): HostExtensions? = if (map.isEmpty()) null else build()",
    "    }",
    "",
    "    public companion object {",
    "        public val EMPTY: HostExtensions = HostExtensions(emptyMap())",
    "",
    "        public fun build(block: Builder.() -> Unit): HostExtensions =",
    "            Builder().apply(block).build()",
    "",
    "        public fun buildOrNull(block: Builder.() -> Unit): HostExtensions? =",
    "            Builder().apply(block).buildOrNull()",
    "",
    "        internal fun fromJson(value: JsonValue): HostExtensions {",
    '            val obj = JsonCodec.asObject(value, "HostExtensions")',
    "            return HostExtensions(",
    "                java.util.Collections.unmodifiableMap(",
    "                    obj.entries.mapValuesTo(LinkedHashMap(obj.entries.size)) { (_, v) -> ExtValue.fromJson(v) },",
    "                ),",
    "            )",
    "        }",
    "    }",
    "}",
  );
  return lines;
}

function emitEvalData(plan: EvalDataPlan, streamable: boolean): string[] {
  const lines: string[] = [
    "public sealed interface EvalData {",
    "    public data object Null : EvalData",
    "    public data class Bool(public val value: Boolean) : EvalData",
    "    public data class Int(public val value: Long) : EvalData",
    "    public data class Double(public val value: kotlin.Double) : EvalData {",
    "        init {",
    '            require(value.isFinite()) { "EvalData.Double must be finite: $value" }',
    "        }",
    "    }",
    "    public data class String(public val value: kotlin.String) : EvalData",
    "    public data class Array(public val items: List<EvalData>) : EvalData",
    "    public data class Object(public val entries: Map<kotlin.String, EvalData>) : EvalData",
  ];
  if (plan.handleType) {
    lines.push(`    public data class Handle(public val value: ${plan.handleType}) : EvalData`);
  }
  if (plan.summaryType) {
    lines.push(`    public data class Summary(public val value: ${plan.summaryType}) : EvalData`);
  }
  lines.push(
    "",
    "    public companion object {",
    "        internal fun fromJson(value: JsonValue): EvalData = DeepRecursiveFunction<JsonValue, EvalData> { node ->",
    "            when (node) {",
    "                JsonNull -> Null",
    "                is JsonBool -> Bool(node.value)",
    "                is JsonNumber -> {",
    "                    if (!node.raw.contains('.') && !node.raw.contains('e') && !node.raw.contains('E')) {",
    "                        try {",
    "                            Int(node.toLong())",
    "                        } catch (_: ArithmeticException) {",
    "                            Double(node.toDouble())",
    "                        }",
    "                    } else {",
    "                        Double(node.toDouble())",
    "                    }",
    "                }",
    "                is JsonString -> String(node.value)",
    "                is JsonArray -> Array(node.items.map { callRecursive(it) })",
    "                is JsonObject -> Object(node.entries.mapValues { (_, v) -> callRecursive(v) })",
    "            }",
    "        }(value)",
    "    }",
    "}",
    "",
    "internal fun EvalData.toJson(): JsonValue = DeepRecursiveFunction<EvalData, JsonValue> { node ->",
    "    when (node) {",
    "        EvalData.Null -> JsonNull",
    "        is EvalData.Bool -> JsonBool(node.value)",
    "        is EvalData.Int -> JsonNumber.of(node.value)",
    "        is EvalData.Double -> JsonNumber.of(node.value)",
    "        is EvalData.String -> JsonString(node.value)",
    "        is EvalData.Array -> JsonArray(node.items.map { callRecursive(it) })",
    "        is EvalData.Object -> JsonObject(node.entries.mapValues { (_, v) -> callRecursive(v) })",
  );
  if (plan.handleType) {
    lines.push("        is EvalData.Handle -> node.value.toJson()");
  }
  if (plan.summaryType) {
    lines.push("        is EvalData.Summary -> node.value.toJson()");
  }
  lines.push("    }", "}(this)");
  if (streamable) {
    lines.push(
      "",
      "internal fun EvalData.writeJson(writer: JsonStreamWriter) {",
      "    DeepRecursiveFunction<EvalData, Unit> { node ->",
      "        when (node) {",
      '            EvalData.Null -> writer.raw("null")',
      "            is EvalData.Bool -> writer.bool(node.value)",
      "            is EvalData.Int -> writer.long(node.value)",
      "            is EvalData.Double -> writer.double(node.value)",
      "            is EvalData.String -> writer.string(node.value)",
      "            is EvalData.Array -> {",
      "                writer.byte(0x5B)",
      "                for (i in node.items.indices) {",
      "                    if (i > 0) writer.byte(0x2C)",
      "                    callRecursive(node.items[i])",
      "                }",
      "                writer.byte(0x5D)",
      "            }",
      "            is EvalData.Object -> {",
      "                writer.byte(0x7B)",
      "                var first = true",
      "                for ((k, v) in node.entries) {",
      "                    if (!first) writer.byte(0x2C)",
      "                    first = false",
      "                    writer.string(k)",
      "                    writer.byte(0x3A)",
      "                    callRecursive(v)",
      "                }",
      "                writer.byte(0x7D)",
      "            }",
    );
    if (plan.handleType) {
      lines.push("            is EvalData.Handle -> node.value.writeJson(writer)");
    }
    if (plan.summaryType) {
      lines.push("            is EvalData.Summary -> node.value.writeJson(writer)");
    }
    lines.push("        }", "    }(this)", "}");
  }
  return lines;
}

function emitStringEnum(def: StringEnumDef): string[] {
  const lines: string[] = [];
  lines.push(`public enum class ${def.name}(public val wireValue: String) {`);
  def.values.forEach((v, idx) => {
    const suffix = idx === def.values.length - 1 ? ";" : ",";
    lines.push(`    ${toEnumIdentifier(v)}("${v}")${suffix}`);
  });
  lines.push("");
  lines.push("    internal fun toJson(): JsonValue = JsonString(wireValue)");
  lines.push("");
  lines.push("    public companion object {");
  lines.push(`        internal fun fromJson(value: JsonValue): ${def.name} {`);
  lines.push(`            val raw = JsonCodec.asString(value, "${def.name}")`);
  lines.push("            return entries.firstOrNull { it.wireValue == raw }");
  lines.push(`                ?: throw ProtocolDecodeException("Unknown ${def.name}: $raw")`);
  lines.push("        }");
  lines.push("    }");
  lines.push("}");
  return lines;
}

function emitObject(def: ObjectPlan, parents: string[]): string[] {
  const { nonLiteralFields, literalFields } = def;
  const superClause = parents.length > 0 ? ` : ${parents.join(", ")}` : "";
  const lines: string[] = [];

  if (nonLiteralFields.length === 0) {
    // Pure marker object (e.g. NodeVisibilityHidden with only literal kind="hidden")
    lines.push(`public data object ${def.name}${superClause} {`);
    for (const lf of literalFields) {
      lines.push(`    public val ${lf.name}: String get() = "${lf.literalString}"`);
    }
    lines.push("    internal fun toJson(): JsonObject = JsonObject(mapOf(");
    for (const lf of literalFields) {
      lines.push(`        "${lf.name}" to JsonString("${lf.literalString}"),`);
    }
    lines.push("    ))");
    if (def.stream) {
      lines.push(...emitObjectStreamWrite(def.stream));
    }
    lines.push("");
    lines.push(`    internal fun fromJson(value: JsonValue): ${def.name} {`);
    lines.push(`        val obj = JsonCodec.asObject(value, "${def.name}")`);
    for (const lf of literalFields) {
      const actual = `actual${lf.name.charAt(0).toUpperCase()}${lf.name.slice(1)}`;
      lines.push(
        `        val ${actual} = JsonCodec.asString(obj.require("${lf.name}", "${def.name}"), "${def.name}.${lf.name}")`,
      );
      lines.push(`        if (${actual} != "${lf.literalString}") {`);
      lines.push(
        `            throw ProtocolDecodeException("Expected ${def.name}.${lf.name} == '${lf.literalString}', got '$${actual}'")`,
      );
      lines.push("        }");
    }
    lines.push(`        return ${def.name}`);
    lines.push("    }");
    lines.push("}");
    return lines;
  }

  const internalCtor = INTERNAL_CONSTRUCTOR_TYPES.has(def.name);
  const internalFields = INTERNAL_FIELDS.get(def.name);
  const hasPublicRpcErrorCtor = def.name === "RpcError";
  if (internalCtor) {
    lines.push("@ConsistentCopyVisibility");
  }
  lines.push(`public data class ${def.name}${internalCtor ? " internal constructor" : ""}(`);
  nonLiteralFields.forEach((f, idx) => {
    const fieldVis = internalFields?.has(f.name) ? "internal" : "public";
    const omitDefault = hasPublicRpcErrorCtor && f.name === "data";
    const defaultVal = f.optional && !omitDefault ? " = null" : "";
    const comma = idx === nonLiteralFields.length - 1 ? "" : ",";
    lines.push(
      `    ${fieldVis} val ${kotlinIdent(f.name)}: ${kotlinType(f.type, f.optional)}${defaultVal}${comma}`,
    );
  });
  lines.push(`)${superClause} {`);
  if (hasPublicRpcErrorCtor) {
    lines.push(
      "    public constructor(code: ErrorCode, message: String) : this(code, message, null)",
    );
    lines.push("");
  }

  for (const lf of literalFields) {
    lines.push(`    public val ${kotlinIdent(lf.name)}: String = "${lf.literalString}"`);
  }

  lines.push("    internal fun toJson(): JsonObject {");
  lines.push("        val map = LinkedHashMap<String, JsonValue>()");
  for (const f of def.fields) {
    if (f.literalString !== undefined) {
      lines.push(`        map["${f.name}"] = JsonString("${f.literalString}")`);
    } else if (f.optional) {
      lines.push(
        `        ${kotlinIdent(f.name)}?.let { map["${f.name}"] = ${encodeExpr("it", f.type)} }`,
      );
    } else {
      lines.push(`        map["${f.name}"] = ${encodeExpr(kotlinIdent(f.name), f.type)}`);
    }
  }
  lines.push("        return JsonObject(map)");
  lines.push("    }");
  if (def.stream) {
    lines.push(...emitObjectStreamWrite(def.stream));
  }
  lines.push("");
  lines.push("    public companion object {");
  lines.push(`        internal fun fromJson(value: JsonValue): ${def.name} {`);
  lines.push(`            val obj = JsonCodec.asObject(value, "${def.name}")`);
  for (const lf of literalFields) {
    const actual = `actual${lf.name.charAt(0).toUpperCase()}${lf.name.slice(1)}`;
    lines.push(
      `            val ${actual} = JsonCodec.asString(obj.require("${lf.name}", "${def.name}"), "${def.name}.${lf.name}")`,
    );
    lines.push(`            if (${actual} != "${lf.literalString}") {`);
    lines.push(
      `                throw ProtocolDecodeException("Expected ${def.name}.${lf.name} == '${lf.literalString}', got '$${actual}'")`,
    );
    lines.push("            }");
  }
  lines.push(`            return ${def.name}(`);
  nonLiteralFields.forEach((f, idx) => {
    const comma = idx === nonLiteralFields.length - 1 ? "" : ",";
    lines.push(`                ${kotlinIdent(f.name)} = ${emitFieldDecode(def.name, f)}${comma}`);
  });
  lines.push("            )");
  lines.push("        }");
  lines.push("    }");
  lines.push("}");
  return lines;
}

function emitFieldDecode(owner: string, f: FieldPlan, nodeDecoder?: string): string {
  const label = `${owner}.${f.name}`;
  if (
    nodeDecoder &&
    f.type.kind === "array" &&
    f.type.item.kind === "ref" &&
    f.type.item.name === "FlutterSnapshotNode"
  ) {
    const decode = (expr: string) =>
      `JsonCodec.asArray(${expr}, "${label}").items.map(::${nodeDecoder})`;
    return f.optional
      ? `obj.entries["${f.name}"]?.takeUnless { it is JsonNull }?.let { ${decode("it")} }`
      : decode(`obj.require("${f.name}", "${owner}")`);
  }
  if (f.optional) {
    return `obj.entries["${f.name}"]?.takeUnless { it is JsonNull }?.let { ${decodeExpr("it", f.type, label)} }`;
  }
  return decodeExpr(`obj.require("${f.name}", "${owner}")`, f.type, label);
}

function kotlinStringLiteral(text: string): string {
  return JSON.stringify(text).replace(/\$/g, "\\$");
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

function emitKotlinWriteValue(
  expr: string,
  type: StreamValue,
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
    case "evalData":
      return [`${indent}${expr}.writeJson(writer)`];
    case "stringEnum":
      return [`${indent}writer.string(${expr}.wireValue)`];
    case "object":
      return [`${indent}${expr}.writeJson(writer)`];
    case "forest":
      return [
        `${indent}writer.writeForest(${expr}, { it.${kotlinIdent(type.children)} }, ${kotlinStringLiteral(type.prefix)}) { w, item ->`,
        `${indent}    item.writeJsonHeader(w)`,
        `${indent}}`,
      ];
    case "array": {
      const idxVar = depth === 0 ? "i" : `i${depth}`;
      return [
        `${indent}writer.byte(0x5B)`,
        `${indent}for (${idxVar} in ${expr}.indices) {`,
        `${indent}    if (${idxVar} > 0) writer.byte(0x2C)`,
        ...emitKotlinWriteValue(`${expr}[${idxVar}]`, type.item, `${indent}    `, depth + 1),
        `${indent}}`,
        `${indent}writer.byte(0x5D)`,
      ];
    }
  }
}

function emitObjectStreamWrite(plan: StreamPlan): string[] {
  const name = plan.headerOnly ? "writeJsonHeader" : "writeJson";
  const lines = ["", `    internal fun ${name}(writer: JsonStreamWriter) {`];
  if (plan.opening !== "inline") lines.push("        writer.byte(0x7B)");
  if (plan.opening === "trackFirst") lines.push("        var first = true");
  for (const field of plan.fields) {
    const { key, value, optional } = field;
    const member = `this.${kotlinIdent(field.name)}`;
    const indent = optional ? "            " : "        ";
    if (optional) lines.push(`        ${member}?.let { value ->`);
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
    lines.push(`${indent}writer.raw(${kotlinStringLiteral(key)})`);
    lines.push(...emitKotlinWriteValue(optional ? "value" : member, value, indent));
    if (optional) lines.push("        }");
  }
  if (!plan.headerOnly) lines.push("        writer.byte(0x7D)");
  lines.push("    }");
  return lines;
}

function emitDiscriminatedUnion(
  def: DiscriminatedUnionDef,
  parents: string[],
  streamable: ReadonlySet<string>,
): string[] {
  const superClause = parents.length > 0 ? ` : ${parents.join(", ")}` : "";
  const lines: string[] = [];
  lines.push(`public sealed interface ${def.name}${superClause} {`);
  lines.push("    public companion object {");
  lines.push(`        internal fun fromJson(value: JsonValue): ${def.name} {`);
  lines.push(`            val obj = JsonCodec.asObject(value, "${def.name}")`);
  lines.push(
    `            return when (val tag = JsonCodec.asString(obj.require("${def.discriminator}", "${def.name}"), "${def.name}.${def.discriminator}")) {`,
  );
  for (const v of def.variants) {
    lines.push(`                "${v.tagValue}" -> ${v.memberName}.fromJson(obj)`);
  }
  lines.push(
    `                else -> throw ProtocolDecodeException("Unknown ${def.name}.${def.discriminator}: $tag")`,
  );
  lines.push("            }");
  lines.push("        }");
  lines.push("    }");
  lines.push("}");
  lines.push("");
  lines.push(`internal fun ${def.name}.toJson(): JsonObject = when (this) {`);
  for (const v of def.variants) {
    lines.push(`    is ${v.memberName} -> toJson()`);
  }
  lines.push("}");
  if (streamable.has(def.name)) {
    lines.push("");
    lines.push(`internal fun ${def.name}.writeJson(writer: JsonStreamWriter) {`);
    lines.push("    when (this) {");
    for (const v of def.variants) {
      lines.push(`        is ${v.memberName} -> writeJson(writer)`);
    }
    lines.push("    }");
    lines.push("}");
  }
  return lines;
}

function emitShapeUnion(def: ShapeUnionPlan, parents: string[]): string[] {
  const superClause = parents.length > 0 ? ` : ${parents.join(", ")}` : "";
  const lines: string[] = [];
  lines.push(`public sealed interface ${def.name}${superClause} {`);
  lines.push("    public companion object {");
  lines.push(`        internal fun fromJson(value: JsonValue): ${def.name} {`);
  lines.push(`            val obj = JsonCodec.asObject(value, "${def.name}")`);
  lines.push("            val keys = obj.entries.keys");
  lines.push("            return when {");
  for (const v of def.variants) {
    const checks = v.checks.map(({ key, present }) => `"${key}" ${present ? "in" : "!in"} keys`);
    lines.push(`                ${checks.join(" && ")} -> ${v.memberName}.fromJson(obj)`);
  }
  lines.push(
    `                else -> throw ProtocolDecodeException("Cannot match ${def.name} for keys: $keys")`,
  );
  lines.push("            }");
  lines.push("        }");
  lines.push("    }");
  lines.push("}");
  lines.push("");
  lines.push(`internal fun ${def.name}.toJson(): JsonObject = when (this) {`);
  for (const v of def.variants) {
    lines.push(`    is ${v.memberName} -> toJson()`);
  }
  lines.push("}");
  return lines;
}
