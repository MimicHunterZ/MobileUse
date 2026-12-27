import type { FieldPlan, FieldType, PlanType } from "../plan.ts";
import { kotlinIdent, kotlinStringLiteral } from "./types.ts";

interface KotlinDecodeTarget {
  valueType: string;
  nullType: string;
  errorType: string;
  visibility: "internal" | "private";
  indent: string;
  isTransport: boolean;
}

export const TRANSPORT_DECODE_TARGET: KotlinDecodeTarget = {
  valueType: "JsonValue",
  nullType: "JsonNull",
  errorType: "ProtocolDecodeException",
  visibility: "internal",
  indent: "    ",
  isTransport: true,
};

export const FLUTTER_SNAPSHOT_DECODE_TARGET: KotlinDecodeTarget = {
  valueType: "FlutterJsonValue",
  nullType: "FlutterJsonNull",
  errorType: "FlutterDecodeException",
  visibility: "private",
  indent: "        ",
  isTransport: false,
};

export const FLUTTER_EVAL_DECODE_TARGET: KotlinDecodeTarget = {
  ...FLUTTER_SNAPSHOT_DECODE_TARGET,
  indent: "    ",
};

function kotlinDecodeExpr(
  expr: string,
  type: FieldType,
  fieldLabel: string,
  target: KotlinDecodeTarget,
): string {
  switch (type.kind) {
    case "string":
      return `${expr}.asString("${fieldLabel}")`;
    case "boolean":
      return `${expr}.asBoolean("${fieldLabel}")`;
    case "int":
      return `${expr}.asInt("${fieldLabel}")`;
    case "int64":
      return `${expr}.asLong("${fieldLabel}")`;
    case "double":
      return `${expr}.asDouble("${fieldLabel}")`;
    case "ref":
      return `decode${type.name}(${expr})`;
    case "array":
      return `${expr}.asArray("${fieldLabel}").items.map { item -> ${kotlinDecodeExpr("item", type.item, `${fieldLabel}[]`, target)} }`;
    case "jsonValue":
      if (target.isTransport) return expr;
      throw new Error(`Unsupported Flutter bridge field type: ${type.kind}`);
    case "jsonObject":
      if (target.isTransport) return `${expr}.asObject("${fieldLabel}").entries`;
      throw new Error(`Unsupported Flutter bridge field type: ${type.kind}`);
    case "hostExtensions":
      if (target.isTransport) return `decodeHostExtensions(${expr})`;
      throw new Error(`Unsupported Flutter bridge field type: ${type.kind}`);
    case "evalData":
      if (target.isTransport) return `decodeEvalData(${expr})`;
      throw new Error(`Unsupported Flutter bridge field type: ${type.kind}`);
  }
}

export function emitKotlinFieldDecode(
  owner: string,
  f: FieldPlan,
  target: KotlinDecodeTarget,
  nodeDecoder?: string,
): string {
  const label = `${owner}.${f.name}`;
  if (
    nodeDecoder &&
    f.type.kind === "array" &&
    f.type.item.kind === "ref" &&
    f.type.item.name === "FlutterSnapshotNode"
  ) {
    const decode = (expr: string) => `${expr}.asArray("${label}").items.map(::${nodeDecoder})`;
    return f.optional
      ? `obj.entries["${f.name}"]?.takeUnless { it is ${target.nullType} }?.let { ${decode("it")} }`
      : decode(`obj.require("${f.name}", "${owner}")`);
  }
  if (f.optional) {
    return f.nullable
      ? `obj.entries["${f.name}"]?.takeUnless { it is ${target.nullType} }?.let { ${kotlinDecodeExpr("it", f.type, label, target)} }`
      : `obj.entries["${f.name}"]?.let { ${kotlinDecodeExpr("it", f.type, label, target)} }`;
  }
  return kotlinDecodeExpr(`obj.require("${f.name}", "${owner}")`, f.type, label, target);
}

export function emitKotlinTypeDecoder(def: PlanType, target: KotlinDecodeTarget): string[] {
  const i = target.indent;
  switch (def.kind) {
    case "stringEnum":
      // Kotlin 1.8 lacks Enum.entries. Copy values once per decoder.
      return [
        `${i}private val all${def.name} = ${def.name}.values()`,
        `${i}${target.visibility} fun decode${def.name}(value: ${target.valueType}): ${def.name} {`,
        `${i}    val raw = value.asString("${def.name}")`,
        `${i}    return all${def.name}.firstOrNull { it.wireValue == raw }`,
        `${i}        ?: throw ${target.errorType}("Unknown ${def.name}: $raw")`,
        `${i}}`,
      ];
    case "discriminatedUnion":
      return [
        `${i}${target.visibility} fun decode${def.name}(value: ${target.valueType}): ${def.name} {`,
        `${i}    val obj = value.asObject("${def.name}")`,
        `${i}    return when (val tag = obj.require("${def.discriminator}", "${def.name}").asString("${def.name}.${def.discriminator}")) {`,
        ...def.variants.map((v) => `${i}        "${v.tagValue}" -> decode${v.memberName}(obj)`),
        `${i}        else -> throw ${target.errorType}("Unknown ${def.name}.${def.discriminator}: $tag")`,
        `${i}    }`,
        `${i}}`,
      ];
    case "shapeUnion":
      if (!target.isTransport) {
        throw new Error(`Unsupported shapeUnion in Flutter bridge: ${def.name}`);
      }
      return [
        `${i}${target.visibility} fun decode${def.name}(value: ${target.valueType}): ${def.name} {`,
        `${i}    val obj = value.asObject("${def.name}")`,
        `${i}    val keys = obj.entries.keys`,
        `${i}    return when {`,
        ...def.variants.map((v) => {
          const checks = v.checks.map(
            ({ key, present }) => `"${key}" ${present ? "in" : "!in"} keys`,
          );
          return `${i}        ${checks.join(" && ")} -> decode${v.memberName}(obj)`;
        }),
        `${i}        else -> throw ${target.errorType}("Cannot match ${def.name} for keys: $keys")`,
        `${i}    }`,
        `${i}}`,
      ];
    case "object": {
      const lines: string[] = [];
      if (def.strictKeys) {
        const keyLiterals = def.fields.map((f) => JSON.stringify(f.name)).join(", ");
        lines.push(`${i}private val keys${def.name} = setOf(${keyLiterals})`);
      }
      lines.push(
        `${i}${target.visibility} fun decode${def.name}(value: ${target.valueType}): ${def.name} {`,
      );
      const read = def.strictKeys
        ? `strictObject(value, "${def.name}", keys${def.name})`
        : `value.asObject("${def.name}")`;
      lines.push(`${i}    val obj = ${read}`);
      for (const field of def.literalFields) {
        lines.push(
          `${i}    requireLiteral(obj, "${def.name}", "${field.name}", ${kotlinStringLiteral(field.literalString)})`,
        );
      }
      if (def.nonLiteralFields.length === 0) {
        lines.push(`${i}    return ${def.name}`);
      } else {
        lines.push(`${i}    return ${def.name}(`);
        def.nonLiteralFields.forEach((f, idx) => {
          const comma = idx === def.nonLiteralFields.length - 1 ? "" : ",";
          lines.push(
            `${i}        ${kotlinIdent(f.name)} = ${emitKotlinFieldDecode(def.name, f, target)}${comma}`,
          );
        });
        lines.push(`${i}    )`);
      }
      lines.push(`${i}}`);
      return lines;
    }
  }
}
