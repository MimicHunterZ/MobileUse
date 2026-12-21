import { Type } from "@sinclair/typebox";
import { expect, it } from "vitest";
import {
  FLUTTER_CHANNEL_SCHEMAS,
  FlutterChannel,
  FlutterSnapshotNodeSchema,
  FlutterSnapshotSchema,
  PROTOCOL_SCHEMAS,
} from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { emitKotlinFlutterBridge, emitKotlinProtocol, emitKotlinTransport } from "./emit-kotlin.ts";
import { emitSwift } from "./emit-swift.ts";
import { buildIR } from "./ir.ts";
import { buildGenerationPlan } from "./plan.ts";

const sample = Type.Object(
  {
    label: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    kind: Type.Literal("示例"),
    count: Type.Integer(),
  },
  { $id: "Sample", additionalProperties: false },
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
  const kotlinProto = emitKotlinProtocol(plan, constants);
  const kotlinTransport = emitKotlinTransport(plan, constants);
  const swift = emitSwift(plan, constants);

  expect(kotlinProto).toContain("label: String? = null");
  expect(kotlinProto).not.toContain("fromJson");
  expect(kotlinProto).not.toContain("toJson");
  expect(kotlinProto).not.toContain("writeJson");
  expect(kotlinProto).not.toContain("JsonValue");
  expect(kotlinProto).not.toContain("JsonStreamWriter");

  expect(kotlinTransport).toContain('obj.entries["label"]?.takeUnless { it is JsonNull }');
  expect(kotlinTransport).toContain(String.raw`value.label?.let { fieldValue ->
            first = false
            writer.raw("\"label\":")
            writer.string(fieldValue)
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
  for (const source of [emitKotlinTransport(plan, constants), emitSwift(plan, constants)]) {
    expect(source).not.toContain("var first");
    expect(source).not.toContain("writer.byte(0x2C)");
    expect(source).toMatch(
      /writer\.byte\(0x7B\)[\s\S]*writer\.bool\((?:value|fieldValue)\)[\s\S]*writer\.byte\(0x7D\)/,
    );
  }
});

it("keeps Kotlin wire codecs internal inside transport and Swift JSON conversion helpers internal", () => {
  const plan = buildGenerationPlan(buildIR([sample]), ["Sample"]);
  const protoKt = emitKotlinProtocol(plan, constants);
  const transportKt = emitKotlinTransport(plan, constants);
  const swift = emitSwift(plan, constants);

  expect(protoKt).not.toContain("JsonObject");
  expect(protoKt).not.toContain("JsonValue");
  expect(transportKt).toContain("package io.github.mimichunterz.mobileuse.transport");
  expect(transportKt).toContain("internal object GeneratedWireCodec");
  expect(transportKt).toContain("internal fun encodeSample(value: Sample): JsonObject");
  expect(transportKt).toContain("internal fun decodeSample(value: JsonValue): Sample");
  expect(transportKt).toContain(
    "internal fun writeSample(value: Sample, writer: JsonStreamWriter)",
  );
  expect(transportKt).toContain("if (!keysSample.containsAll(obj.entries.keys))");
  expect(transportKt).not.toContain("public ");
  expect(swift).toContain("internal var jsonValue: JsonValue");
  expect(swift).not.toContain("public var jsonValue: JsonValue");
});

it("splits Kotlin protocol DTOs, transport wire/dispatcher, and Flutter bridge cleanly and emits strongly typed Swift", () => {
  const ir = buildIR([...PROTOCOL_SCHEMAS, FlutterSnapshotNodeSchema, FlutterSnapshotSchema]);
  const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"]);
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
  expect(plan.rpcEnvelopeTypes).toEqual(
    new Set([
      "RpcError",
      "RpcRequest",
      "RpcSuccessResponse",
      "RpcErrorResponse",
      "RpcResponse",
      "RpcCancel",
      "RpcEvent",
      "RpcMessage",
    ]),
  );
  expect(plan.flutterPayload?.types.map((t) => t.name)).toContain("FlutterElementTable");
  expect(plan.flutterPayload?.types.map((t) => t.name)).not.toContain("RpcRequest");
  expect(plan.rpcModules.map((m) => m.name)).toEqual(["ui", "runtime"]);

  const kotlinProto = emitKotlinProtocol(plan, constants);
  expect(kotlinProto).toContain("package io.github.mimichunterz.mobileuse.protocol");
  expect(kotlinProto).toContain("public sealed interface ExtValue");
  expect(kotlinProto).toContain("public class HostExtensions private constructor(");
  expect(kotlinProto).toContain("public val ext: HostExtensions? = null");
  expect(kotlinProto).toContain("public sealed interface EvalData");
  expect(kotlinProto).toContain(
    "public data class Handle(public val value: EvalHandle) : EvalData",
  );
  expect(kotlinProto).toContain(
    "public data class Summary(public val value: EvalValueSummary) : EvalData",
  );
  expect(kotlinProto).toContain("public val value: EvalData");
  for (const forbidden of [
    "RpcMessage",
    "RpcRequest",
    "RpcResponse",
    "RpcSuccessResponse",
    "RpcErrorResponse",
    "RpcCancel",
    "RpcEvent",
    "RpcError",
    "JsonValue",
    "JsonCodec",
    "JsonStreamWriter",
    "ProtocolDecodeException",
    "FlutterSnapshotPayload",
    "toJson",
    "fromJson",
    "writeJson",
    "asResponse",
    "asEvent",
    "encodeRpcSuccessResponse",
  ]) {
    expect(kotlinProto).not.toContain(forbidden);
  }

  const kotlinTransport = emitKotlinTransport(plan, constants);
  expect(kotlinTransport).toContain("package io.github.mimichunterz.mobileuse.transport");
  expect(kotlinTransport).toContain("internal sealed interface RpcMessage");
  expect(kotlinTransport).toContain("internal data class RpcRequest(");
  expect(kotlinTransport).toContain("internal data class RpcError(");
  expect(kotlinTransport).toContain("internal object GeneratedWireCodec");
  expect(kotlinTransport).toContain("internal object GeneratedDispatcher");
  expect(kotlinTransport).toContain(
    "fun descriptors(hasEvalService: Boolean): List<ModuleDescriptor>",
  );
  expect(kotlinTransport).toContain("encodeRpcSuccessResponse");
  expect(kotlinTransport).toContain("writeEvalHandle(node.value, writer)");
  expect(kotlinTransport).toContain("writeEvalValueSummary(node.value, writer)");
  expect(kotlinTransport).not.toContain("public ");
  expect(kotlinTransport).not.toContain("FlutterSnapshotPayload");

  const kotlinFlutter = emitKotlinFlutterBridge(plan, constants);
  expect(kotlinFlutter).toContain("package io.github.mimichunterz.mobileuse.flutter");
  expect(kotlinFlutter).toContain("internal class FlutterDecodeException");
  expect(kotlinFlutter).toContain("internal class FlutterSnapshotPayload private constructor(");
  expect(kotlinFlutter).toContain(`const val CHANNEL: String = "${FlutterChannel.channel}"`);
  expect(kotlinFlutter).toContain(`const val METHOD: String = "${FlutterChannel.snapshot}"`);
  expect(kotlinFlutter).toContain(`const val READY: String = "${FlutterChannel.ready}"`);
  expect(kotlinFlutter).toContain("private sealed interface FlutterJsonValue");
  expect(kotlinFlutter).not.toContain("mobileuse.transport");
  expect(kotlinFlutter).not.toContain("public ");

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

it("preserves Swift RPC envelope restrictions and Dart private channel encoding", () => {
  const fullPlan = buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), []);
  const swift = emitSwift(fullPlan, constants);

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
