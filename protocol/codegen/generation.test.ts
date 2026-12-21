import { Type } from "@sinclair/typebox";
import { expect, it } from "vitest";
import { FLUTTER_CHANNEL_SCHEMAS, FlutterChannel, PROTOCOL_SCHEMAS } from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { emitKotlin } from "./emit-kotlin.ts";
import { emitSwift } from "./emit-swift.ts";
import { buildIR } from "./ir.ts";
import { buildGenerationPlan } from "./plan.ts";

const sample = Type.Object(
  {
    label: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    kind: Type.Literal("示例"),
    count: Type.Integer(),
  },
  { $id: "Sample" },
);
const constants = {
  protocolVersion: 1,
  maxFrameBytes: 1024,
  iosSimulatorPortStart: 1,
  iosSimulatorPortEnd: 2,
  iosEvalWorkerThreadName: "eval-worker",
  methods: {},
  events: [],
  responses: [],
  flutter: FlutterChannel,
};

it("writes the first comma only if the nullable leading field was emitted", () => {
  const plan = buildGenerationPlan(buildIR([sample]), ["Sample"]);
  const kotlin = emitKotlin(plan, constants);
  const swift = emitSwift(plan, constants);

  expect(kotlin).toContain("label: String? = null");
  expect(kotlin).toContain('obj.entries["label"]?.takeUnless { it is JsonNull }');
  expect(kotlin).toContain(String.raw`this.label?.let { value ->
            first = false
            writer.raw("\"label\":")
            writer.string(value)
        }
        if (!first) writer.byte(0x2C)
        writer.raw("\"kind\":")
        writer.string("示例")
        writer.raw(",\"count\":")`);

  expect(swift).toContain("label: String? = nil");
  expect(swift).toContain("container.decodeIfPresent(String.self, forKey: .label)");
  expect(swift).toContain(`internal var jsonValue: JsonValue {
        var fields: [String: JsonValue] = [:]
        if let value = self.label { fields["label"] = .string(value) }
        fields["kind"] = .string("示例")
        fields["count"] = .int(Int64(self.count))
        return .object(fields)
    }`);
  expect(swift).toContain(`if let value = self.label {
            first = false
            writer.raw(#""label":"#)
            writer.string(value)
        }
        if !first { writer.byte(0x2C) }
        writer.raw(#""kind":"示例""#)
        writer.raw(#","count":"#)`);
});

it("handles an object whose only field can be omitted without a separator flag", () => {
  const object = Type.Object({ flag: Type.Optional(Type.Boolean()) }, { $id: "Flags" });
  const plan = buildGenerationPlan(buildIR([object]), ["Flags"]);
  for (const source of [emitKotlin(plan, constants), emitSwift(plan, constants)]) {
    expect(source).not.toContain("var first");
    expect(source).not.toContain("writer.byte(0x2C)");
    expect(source).toMatch(
      /writer\.byte\(0x7B\)[\s\S]*writer\.bool\(value\)[\s\S]*writer\.byte\(0x7D\)/,
    );
  }
});

it("keeps Kotlin and Swift JSON conversion helpers internal", () => {
  const plan = buildGenerationPlan(buildIR([sample]), ["Sample"]);
  const kotlin = emitKotlin(plan, constants);
  const swift = emitSwift(plan, constants);
  expect(kotlin).toContain("internal fun toJson(): JsonObject");
  expect(kotlin).toContain("internal fun fromJson(value: JsonValue): Sample");
  expect(kotlin).toContain("internal fun writeJson(writer: JsonStreamWriter)");
  expect(kotlin).not.toContain("public fun toJson()");
  expect(swift).toContain("internal var jsonValue: JsonValue");
  expect(swift).not.toContain("public var jsonValue: JsonValue");
});

it("plans HostExtensions for RawNode.ext and EvalData for EvalValue.value and emits strongly typed Kotlin and Swift", () => {
  const plan = buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), ["UiGetTreeResult", "EvalValue"]);
  const rawNode = plan.types.find((t) => t.kind === "object" && t.name === "RawNode");
  const evalValue = plan.types.find((t) => t.kind === "object" && t.name === "EvalValue");
  expect(plan.hostExtensions).toBe(true);
  expect(plan.evalData).toEqual({
    handleType: "EvalHandle",
    summaryType: "EvalValueSummary",
  });
  expect(rawNode?.kind === "object" && rawNode.fields.find((f) => f.name === "ext")?.type).toEqual({
    kind: "hostExtensions",
  });
  expect(
    evalValue?.kind === "object" && evalValue.fields.find((f) => f.name === "value")?.type,
  ).toEqual({
    kind: "evalData",
  });
  expect(plan.streamable.has("EvalHandle")).toBe(true);
  expect(plan.streamable.has("EvalValueSummary")).toBe(true);

  const kotlin = emitKotlin(plan, constants);
  expect(kotlin).toContain("public sealed interface ExtValue");
  expect(kotlin).toContain("public class HostExtensions private constructor(");
  expect(kotlin).toContain("public val ext: HostExtensions? = null");
  expect(kotlin).toContain("public sealed interface EvalData");
  expect(kotlin).toContain("public data class Handle(public val value: EvalHandle) : EvalData");
  expect(kotlin).toContain(
    "public data class Summary(public val value: EvalValueSummary) : EvalData",
  );
  expect(kotlin).toContain("public val value: EvalData");
  expect(kotlin).toContain("value.writeJson(writer)");
  expect(kotlin).not.toContain("public fun toJson()");

  const swift = emitSwift(plan, constants);
  expect(swift).toContain("public enum ExtValue: Codable, Equatable, Sendable");
  expect(swift).toContain("public struct HostExtensions: Codable, Equatable, Sendable");
  expect(swift).toContain("public var ext: HostExtensions?");
  expect(swift).toContain("public enum EvalData: Encodable, Equatable, Sendable");
  expect(swift).toContain("case handle(EvalHandle)");
  expect(swift).toContain("case summary(EvalValueSummary)");
  expect(swift).toContain("public let value: EvalData");
  expect(swift).toContain("public init(\n        value: EvalData\n    )");
  expect(swift).toContain("try value.writeJson(to: &writer)");
  expect(swift).not.toContain("public var jsonValue: JsonValue");
});

it("restricts RPC envelope constructors and params while exposing two-arg RpcError and Flutter channel constants", () => {
  const fullPlan = buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), []);
  const kotlin = emitKotlin(fullPlan, constants);
  const swift = emitSwift(fullPlan, constants);

  for (const name of ["RpcRequest", "RpcEvent", "RpcSuccessResponse", "RpcError"]) {
    expect(kotlin).toContain(
      `@ConsistentCopyVisibility\npublic data class ${name} internal constructor(`,
    );
  }
  expect(kotlin).toContain("internal val params: Map<String, JsonValue>? = null");
  expect(kotlin).toContain(
    "public constructor(code: ErrorCode, message: String) : this(code, message, null)",
  );

  expect(swift).toContain("internal let params: [String: JsonValue]?");
  expect(swift).toContain("public init(code: ErrorCode, message: String)");
  expect(swift).toContain(
    "internal init(\n        code: ErrorCode,\n        message: String,\n        data: [String: JsonValue]?\n    )",
  );
  expect(swift).toContain("public struct EvalValue: Encodable, Equatable, Sendable {");
  expect(swift).toContain("public init(\n        value: EvalData\n    )");

  const dart = emitDart(buildGenerationPlan(buildIR(FLUTTER_CHANNEL_SCHEMAS), []), constants);
  expect(dart).toContain(`const _channel = OptionalMethodChannel('${FlutterChannel.channel}');`);
  expect(dart).toContain("String _encodeSnapshot(FlutterSnapshot snapshot) =>");
  expect(dart).toContain("return _encodeSnapshot(await capture(usePoints, flat));");
  expect(dart).not.toMatch(/\bencodeSnapshot\b/);
  expect(dart).not.toContain("MethodChannel channel,");
  expect(dart).not.toContain("@visibleForTesting");
});
