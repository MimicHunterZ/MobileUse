import type {
  FieldPlan,
  FieldType,
  GenerationPlan,
  ObjectPlan,
  PlanType,
  ProtocolConstants,
} from "./plan.ts";

function toDartEnumCase(value: string): string {
  if (/^[a-z][A-Za-z0-9]*$/.test(value)) return value;
  const parts = value.toLowerCase().split("_").filter(Boolean);
  return parts
    .map((part, idx) => (idx === 0 ? part : part.slice(0, 1).toUpperCase() + part.slice(1)))
    .join("");
}

function dartType(type: FieldType): string {
  switch (type.kind) {
    case "string":
      return "String";
    case "boolean":
      return "bool";
    case "int":
    case "int64":
      return "int";
    case "double":
      return "double";
    case "array":
      return `List<${dartType(type.item)}>`;
    case "ref":
      return type.name;
    default:
      throw new Error(`Unsupported Flutter channel field: ${type.kind}`);
  }
}

function dartDecodeExpr(expr: string, type: FieldType, label: string): string {
  switch (type.kind) {
    case "string":
      return `_asString(${expr}, '${label}')`;
    case "boolean":
      return `_asBool(${expr}, '${label}')`;
    case "int":
    case "int64":
      return `_asInt(${expr}, '${label}')`;
    case "double":
      return `_asDouble(${expr}, '${label}')`;
    case "ref":
      return `_decode${type.name}(${expr})`;
    case "array":
      return `_asList(${expr}, '${label}').map((item) => ${dartDecodeExpr("item", type.item, `${label}[]`)}).toList()`;
    default:
      throw new Error(`Unsupported Flutter channel decode field: ${type.kind}`);
  }
}

function dartDecodeField(owner: string, f: FieldPlan): string {
  const label = `${owner}.${f.name}`;
  if (f.optional) {
    return `map['${f.name}'] == null ? null : ${dartDecodeExpr(`map['${f.name}']`, f.type, label)}`;
  }
  return dartDecodeExpr(`_require(map, '${f.name}', '${owner}')`, f.type, label);
}

function emitDartDecoder(def: PlanType): string[] {
  switch (def.kind) {
    case "stringEnum":
      return [
        `${def.name} _decode${def.name}(Object? value) {`,
        `  final raw = _asString(value, '${def.name}');`,
        `  return ${def.name}.values.firstWhere((e) => e.name == raw, orElse: () => throw FormatException('Unknown ${def.name}: $raw'));`,
        "}",
      ];
    case "discriminatedUnion":
      return [
        `${def.name} _decode${def.name}(Object? value) {`,
        `  final map = _asMap(value, '${def.name}');`,
        `  final tag = _asString(_require(map, '${def.discriminator}', '${def.name}'), '${def.name}.${def.discriminator}');`,
        "  return switch (tag) {",
        ...def.variants.map((v) => `    '${v.tagValue}' => _decode${v.memberName}(map),`),
        `    _ => throw FormatException('Unknown ${def.name}.${def.discriminator}: $tag'),`,
        "  };",
        "}",
      ];
    case "object": {
      const lines = [
        `${def.name} _decode${def.name}(Object? value) {`,
        `  final map = _asMap(value, '${def.name}');`,
      ];
      if (def.strictKeys) {
        const keys = def.fields.map((f) => `'${f.name}'`).join(", ");
        lines.push(
          `  const allowed = {${keys}};`,
          `  if (!map.keys.every(allowed.contains)) throw const FormatException('Unexpected field in ${def.name}');`,
        );
      }
      for (const lf of def.literalFields) {
        lines.push(
          `  if (_asString(_require(map, '${lf.name}', '${def.name}'), '${def.name}.${lf.name}') != '${lf.literalString}') {`,
          `    throw const FormatException('Invalid ${def.name}.${lf.name}');`,
          "  }",
        );
      }
      if (def.nonLiteralFields.length === 0) {
        lines.push(`  return ${def.name}();`, "}");
      } else {
        lines.push(`  return ${def.name}(`);
        for (const f of def.nonLiteralFields) {
          lines.push(`    ${f.name}: ${dartDecodeField(def.name, f)},`);
        }
        lines.push("  );", "}");
      }
      return lines;
    }
    default:
      throw new Error(`Unsupported Flutter channel decode type: ${def.name}`);
  }
}

function emitDartEvalStreamWriters(
  evalValueDef: ObjectPlan,
  handleDef: ObjectPlan | undefined,
  summaryDef: ObjectPlan | undefined,
): string[] {
  const valueField = evalValueDef.fields.find((f) => f.type.kind === "evalData");
  if (!valueField) {
    throw new Error(`Expected evalData field on ${evalValueDef.name}`);
  }
  const lines = [
    "",
    "void writeJsonString(StringBuffer out, String value) {",
    "  out.write('\"');",
    "  var chunkStart = 0;",
    "  final len = value.length;",
    "  for (var i = 0; i < len; i++) {",
    "    final code = value.codeUnitAt(i);",
    "    String? escaped;",
    "    if (code == 0x22) {",
    String.raw`      escaped = r'\"';`,
    "    } else if (code == 0x5c) {",
    String.raw`      escaped = r'\\';`,
    "    } else if (code < 0x20) {",
    "      escaped = switch (code) {",
    String.raw`        0x08 => r'\b',`,
    String.raw`        0x09 => r'\t',`,
    String.raw`        0x0a => r'\n',`,
    String.raw`        0x0c => r'\f',`,
    String.raw`        0x0d => r'\r',`,
    `        _ => '\\\\u\${code.toRadixString(16).padLeft(4, '0')}',`,
    "      };",
    "    }",
    "    if (escaped != null) {",
    "      if (i > chunkStart) out.write(value.substring(chunkStart, i));",
    "      out.write(escaped);",
    "      chunkStart = i + 1;",
    "    }",
    "  }",
    "  if (chunkStart < len) out.write(value.substring(chunkStart));",
    "  out.write('\"');",
    "}",
    "",
    `void write${evalValueDef.name}(StringBuffer out, void Function(StringBuffer out) writeValue) {`,
    `  out.write('{"${valueField.name}":');`,
    "  writeValue(out);",
    "  out.write('}');",
    "}",
  ];
  for (const def of [handleDef, summaryDef]) {
    if (!def) continue;
    const params = def.nonLiteralFields.map((f) => `required ${dartType(f.type)} ${f.name}`);
    lines.push("", `void write${def.name}(StringBuffer out, {${params.join(", ")}}) {`);
    def.fields.forEach((f, idx) => {
      const prefix = idx === 0 ? "{" : ",";
      lines.push(`  out.write('${prefix}"${f.name}":');`);
      if (f.literalString !== undefined) {
        lines.push(`  writeJsonString(out, '${f.literalString}');`);
      } else if (f.type.kind === "string") {
        lines.push(`  writeJsonString(out, ${f.name});`);
      } else {
        lines.push(`  out.write(${f.name});`);
      }
    });
    lines.push("  out.write('}');", "}");
  }
  return lines;
}

export function emitDart(
  { types, flutterEval, evalData }: GenerationPlan,
  { flutter }: ProtocolConstants,
): string {
  const lines = [
    "// Generated by protocol/codegen. Do not edit.",
    "import 'dart:convert';",
    "import 'package:flutter/services.dart' show MissingPluginException, OptionalMethodChannel;",
    "",
    "sealed class _WireValue {",
    "  Object _encode();",
    "}",
  ];
  const byName = new Map(types.map((t) => [t.name, t]));
  const evalValueDef = types.find(
    (t): t is ObjectPlan => t.kind === "object" && t.fields.some((f) => f.type.kind === "evalData"),
  );
  const evalHandleDef = evalData?.handleType
    ? (byName.get(evalData.handleType) as ObjectPlan | undefined)
    : undefined;
  const evalSummaryDef = evalData?.summaryType
    ? (byName.get(evalData.summaryType) as ObjectPlan | undefined)
    : undefined;
  const streamOnlyNames = new Set(
    [evalValueDef?.name, evalHandleDef?.name, evalSummaryDef?.name].filter(
      (n): n is string => n !== undefined,
    ),
  );
  const parents = new Map<string, string>();
  for (const type of types) {
    if (type.kind !== "discriminatedUnion") continue;
    for (const variant of type.variants) parents.set(variant.memberName, type.name);
  }
  for (const type of types) {
    const name = type.name;
    if (streamOnlyNames.has(name)) continue;
    lines.push("");
    if (type.kind === "stringEnum") {
      const useWireValue = type.values.some((v) => toDartEnumCase(v) !== v);
      if (useWireValue) {
        lines.push(
          `enum ${name} implements _WireValue {`,
          ...type.values.map(
            (v, idx) =>
              `  ${toDartEnumCase(v)}('${v}')${idx === type.values.length - 1 ? ";" : ","}`,
          ),
          "",
          `  const ${name}(this.wireValue);`,
          "  final String wireValue;",
          "  @override",
          "  String _encode() => wireValue;",
          "}",
        );
      } else {
        lines.push(
          `enum ${name} implements _WireValue {`,
          `  ${type.values.join(", ")};`,
          "  @override",
          "  String _encode() => name;",
          "}",
        );
      }
      continue;
    }
    if (type.kind === "discriminatedUnion") {
      lines.push(`sealed class ${name} implements _WireValue {}`);
      continue;
    }
    if (type.kind !== "object") throw new Error(`Unsupported Flutter channel type: ${name}`);
    lines.push(`final class ${name} implements ${parents.get(name) ?? "_WireValue"} {`);
    const params = type.nonLiteralFields;
    for (const f of params) lines.push(`  ${dartType(f.type)}${f.optional ? "?" : ""} ${f.name};`);
    if (params.length) {
      lines.push(`  ${name}({`);
      for (const f of params) lines.push(`    ${f.optional ? "" : "required "}this.${f.name},`);
      lines.push("  });");
    }
    lines.push("  @override", "  Map<String, Object?> _encode() => {");
    for (const f of type.fields) {
      const value = f.literalString !== undefined ? `'${f.literalString}'` : f.name;
      lines.push(`    ${f.optional ? `if (${f.name} != null) ` : ""}'${f.name}': ${value},`);
    }
    lines.push("  };", "}");
  }

  if (evalValueDef) {
    lines.push(...emitDartEvalStreamWriters(evalValueDef, evalHandleDef, evalSummaryDef));
  }

  const hasEvalChannel = flutterEval !== undefined;

  if (flutterEval) {
    lines.push(
      "",
      "Map<String, Object?> _decodeJsonObject(Object? raw) {",
      "  final decoded = raw is String ? jsonDecode(raw) : raw;",
      "  return _asMap(decoded, 'arguments');",
      "}",
      "",
      "Map<String, Object?> _asMap(Object? value, String label) {",
      "  if (value is! Map) throw FormatException('Expected object for $label');",
      "  return {for (final entry in value.entries) entry.key.toString(): entry.value};",
      "}",
      "",
      "Object? _require(Map<String, Object?> map, String key, String owner) {",
      "  if (!map.containsKey(key)) throw FormatException('Missing $key in $owner');",
      "  return map[key];",
      "}",
      "",
      "String _asString(Object? value, String label) {",
      "  if (value is String) return value;",
      "  throw FormatException('Expected string for $label');",
      "}",
      "",
      "int _asInt(Object? value, String label) {",
      "  if (value is int) return value;",
      "  throw FormatException('Expected int for $label');",
      "}",
      "",
      "String _encodeWire(_WireValue value) =>",
      "    jsonEncode(value, toEncodable: (item) => (item as _WireValue)._encode());",
    );
    for (const def of flutterEval.paramsTypes) {
      lines.push("", ...emitDartDecoder(def));
    }
  }

  lines.push(
    "",
    `const _channel = OptionalMethodChannel('${flutter.channel}');`,
    "",
    "String _encodeSnapshot(FlutterSnapshot snapshot) =>",
    "    jsonEncode(snapshot, toEncodable: (value) => (value as _WireValue)._encode());",
    "",
    "Future<void> bindSnapshotChannel(",
    "  Future<FlutterSnapshot> Function(bool usePoints, bool flat) capture, {",
    ...(hasEvalChannel
      ? [
          "  Future<FlutterEvalResolveResult> Function(FlutterEvalResolveParams params)? evalResolve,",
          "  Future<FlutterEvalReleaseResult> Function(FlutterEvalReleaseParams params)? evalRelease,",
        ]
      : []),
    "}) async {",
    "  _channel.setMethodCallHandler((call) async {",
    `    if (call.method == '${flutter.snapshot}') {`,
    "      final args = call.arguments;",
    `      final usePoints = args is Map && args['unit'] == '${flutter.iosArguments.unit}';`,
    "      final flat = args is Map && args['flat'] == true;",
    "      return _encodeSnapshot(await capture(usePoints, flat));",
    "    }",
    ...(hasEvalChannel
      ? [
          `    if (call.method == '${flutter.evalResolve}' && evalResolve != null) {`,
          "      final params = _decodeFlutterEvalResolveParams(_decodeJsonObject(call.arguments));",
          "      return _encodeWire(await evalResolve(params));",
          "    }",
          `    if (call.method == '${flutter.evalRelease}' && evalRelease != null) {`,
          "      final params = _decodeFlutterEvalReleaseParams(_decodeJsonObject(call.arguments));",
          "      return _encodeWire(await evalRelease(params));",
          "    }",
        ]
      : []),
    "    throw MissingPluginException();",
    "  });",
    `  await _channel.invokeMethod<void>('${flutter.ready}');`,
    "}",
  );
  return `${lines.join("\n")}\n`;
}
