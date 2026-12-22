import type {
  EvalDataPlan,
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
    case "int":
    case "int64":
      return `_asInt(${expr}, '${label}')`;
    case "ref":
      return `_decode${type.name}(${expr})`;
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
        `  return ${def.name}.values.firstWhere((e) => e.wireValue == raw, orElse: () => throw FormatException('Unknown ${def.name}: $raw'));`,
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
  evalData: EvalDataPlan,
  handleDef: ObjectPlan | undefined,
  summaryDef: ObjectPlan | undefined,
): string[] {
  const lines = [
    "",
    "final class FlutterEvalBridgeRuntime {",
    "  FlutterEvalBridgeRuntime({",
    "    required void Function(String) consumePin,",
    "    required void Function(EvalDataWriter, Object?) writeValue,",
    "  }) : _consumePin = consumePin, _writeValue = writeValue;",
    "",
    "  final void Function(String) _consumePin;",
    "  final void Function(EvalDataWriter, Object?) _writeValue;",
    "",
    "  void consumePin(String pinId) => _consumePin(pinId);",
    "",
    "  String encode(Object? value) {",
    "    final writer = EvalDataWriter._();",
    "    _writeValue(writer, value);",
    "    return writer._finish();",
    "  }",
    "}",
    "",
    "enum _Scope { root, done, emptyArray, array, emptyObject, object, afterKey }",
    "",
    "final class EvalDataWriter {",
    "  EvalDataWriter._();",
    "",
    `  final _out = StringBuffer('{"${evalData.valueField}":');`,
    "  final _handles = <String>{};",
    "  final _scopes = <_Scope>[_Scope.root];",
    "",
    "  void _beforeValue() {",
    "    switch (_scopes.last) {",
    "      case _Scope.root: _scopes.last = _Scope.done;",
    "      case _Scope.emptyArray: _scopes.last = _Scope.array;",
    "      case _Scope.array: _out.write(',');",
    "      case _Scope.afterKey: _scopes.last = _Scope.object;",
    "      default: throw StateError('Unexpected eval value');",
    "    }",
    "  }",
    "",
    "  void _write(Object? value) {",
    "    _beforeValue();",
    "    _out.write(jsonEncode(value));",
    "  }",
    "",
    "  void writeNull() => _write(null);",
    "  void writeBool(bool value) => _write(value);",
    "  void writeNumber(num value) => _write(value);",
    "  void writeString(String value) => _write(value);",
    "",
    "  void beginArray() {",
    "    _beforeValue();",
    "    _out.write('[');",
    "    _scopes.add(_Scope.emptyArray);",
    "  }",
    "",
    "  void beginObject() {",
    "    _beforeValue();",
    "    _out.write('{');",
    "    _scopes.add(_Scope.emptyObject);",
    "  }",
    "",
    "  void writeKey(String key) {",
    "    if (_scopes.last == _Scope.object) {",
    "      _out.write(',');",
    "    } else if (_scopes.last != _Scope.emptyObject) {",
    "      throw StateError('Unexpected eval key');",
    "    }",
    "    _out.write(jsonEncode(key));",
    "    _out.write(':');",
    "    _scopes.last = _Scope.afterKey;",
    "  }",
    "",
    "  void endContainer() {",
    "    _out.write(switch (_scopes.last) {",
    "      _Scope.emptyArray || _Scope.array => ']',",
    "      _Scope.emptyObject || _Scope.object => '}',",
    "      _ => throw StateError('Unexpected end of eval container'),",
    "    });",
    "    _scopes.removeLast();",
    "  }",
  ];
  for (const def of [handleDef, summaryDef]) {
    if (!def) continue;
    const params = def.nonLiteralFields.map((f) => `required ${dartType(f.type)} ${f.name}`);
    const fields = def.fields.map(
      (f) => `'${f.name}': ${f.literalString === undefined ? f.name : `'${f.literalString}'`}`,
    );
    lines.push(
      "",
      `  void write${def.name}({${params.join(", ")}}) {`,
      `    _write({${fields.join(", ")}});`,
    );
    if (def === handleDef) lines.push("    _handles.add(handle);");
    lines.push("  }");
  }
  lines.push(
    "",
    "  String _finish() {",
    "    if (_scopes.last != _Scope.done) throw StateError('Incomplete eval value');",
    `    _out.write(',"${evalData.handlesField}":');`,
    "    _out.write(jsonEncode(_handles.toList(growable: false)));",
    "    _out.write('}');",
    "    return _out.toString();",
    "  }",
    "}",
  );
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
  const evalHandleDef = evalData?.handleType
    ? (byName.get(evalData.handleType) as ObjectPlan | undefined)
    : undefined;
  const evalSummaryDef = evalData?.summaryType
    ? (byName.get(evalData.summaryType) as ObjectPlan | undefined)
    : undefined;
  const streamOnlyNames = new Set(
    [evalData?.ownerType, evalHandleDef?.name, evalSummaryDef?.name].filter(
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
          "  String get wireValue => name;",
          "  @override",
          "  String _encode() => wireValue;",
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

  if (evalData) {
    lines.push(...emitDartEvalStreamWriters(evalData, evalHandleDef, evalSummaryDef));
  }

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
    );
    for (const def of flutterEval.paramsTypes) {
      lines.push("", ...emitDartDecoder(def));
    }
  }

  lines.push(
    "",
    `const _channel = OptionalMethodChannel('${flutter.channel}');`,
    "",
    "String _encodeWire(_WireValue value) =>",
    "    jsonEncode(value, toEncodable: (item) => (item as _WireValue)._encode());",
    "",
    "Future<void> bindSnapshotChannel(",
    "  Future<FlutterSnapshot> Function(bool usePoints, bool flat) capture, {",
    ...(flutterEval
      ? flutterEval.operations.map(
          (op) => `  Future<${op.resultType}> Function(${op.paramsType} params)? ${op.channelKey},`,
        )
      : []),
    "}) async {",
    "  _channel.setMethodCallHandler((call) async {",
    `    if (call.method == '${flutter.snapshot}') {`,
    "      final args = call.arguments;",
    `      final usePoints = args is Map && args['unit'] == '${flutter.iosArguments.unit}';`,
    "      final flat = args is Map && args['flat'] == true;",
    "      return _encodeWire(await capture(usePoints, flat));",
    "    }",
    ...(flutterEval
      ? flutterEval.operations.flatMap((op) => [
          `    if (call.method == '${flutter[op.channelKey]}' && ${op.channelKey} != null) {`,
          `      final params = _decode${op.paramsType}(_decodeJsonObject(call.arguments));`,
          `      return _encodeWire(await ${op.channelKey}(params));`,
          "    }",
        ])
      : []),
    "    throw MissingPluginException();",
    "  });",
    `  await _channel.invokeMethod<void>('${flutter.ready}');`,
    "}",
  );
  return `${lines.join("\n")}\n`;
}
