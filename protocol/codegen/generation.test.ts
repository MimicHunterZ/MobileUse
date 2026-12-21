import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import {
  FLUTTER_CHANNEL_SCHEMAS,
  FlutterChannel,
  FlutterSnapshotNodeSchema,
  FlutterSnapshotSchema,
  PROTOCOL_SCHEMAS,
  SDK_MODULES,
} from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { emitKotlinFlutterBridge, emitKotlinProtocol, emitKotlinTransport } from "./emit-kotlin.ts";
import { emitSwiftFlutterBridge, emitSwiftProtocol, emitSwiftTransport } from "./emit-swift.ts";
import { buildIR, type TypeDef } from "./ir.ts";
import { buildGenerationPlan, type RpcModuleInput } from "./plan.ts";
import { buildStreamContext } from "./stream.ts";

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
  const swiftProto = emitSwiftProtocol(plan, constants);
  const swiftTransport = emitSwiftTransport(plan, constants);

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

  expect(swiftProto).toContain("label: String? = nil");
  expect(swiftProto).not.toContain("Codable");
  expect(swiftProto).not.toContain("Decodable");
  expect(swiftProto).not.toContain("Encodable");
  expect(swiftProto).not.toContain("jsonValue");
  expect(swiftProto).not.toContain("writeJson");
  expect(swiftProto).not.toContain("JsonValue");
  expect(swiftProto).not.toContain("JsonStreamWriter");

  expect(swiftTransport).toContain(
    "internal static func encodeSample(_ value: Sample) -> JsonValue",
  );
  expect(swiftTransport).toContain(`        var fields: [String: JsonValue] = [:]
        if let fieldValue = value.label { fields["label"] = .string(fieldValue) }
        fields["kind"] = .string("示例")
        fields["count"] = .int(Int64(value.count))
        return .object(fields)`);
  expect(swiftTransport).toContain(`if let fieldValue = value.label {
            first = false
            writer.raw(#""label":"#)
            writer.string(fieldValue)
        }
        if !first { writer.byte(0x2C) }
        writer.raw(#""kind":"示例""#)
        writer.raw(#","count":"#)`);
});

it("handles an object whose only field can be omitted without a separator flag", () => {
  const object = Type.Object({ flag: Type.Optional(Type.Boolean()) }, { $id: "Flags" });
  const plan = buildGenerationPlan(buildIR([object]), ["Flags"]);
  for (const source of [
    emitKotlinTransport(plan, constants),
    emitSwiftTransport(plan, constants),
  ]) {
    expect(source).not.toContain("var first");
    expect(source).not.toContain("writer.byte(0x2C)");
    expect(source).toMatch(
      /writer\.byte\(0x7B\)[\s\S]*writer\.bool\((?:value|fieldValue)\)[\s\S]*writer\.byte\(0x7D\)/,
    );
  }
});

it("keeps Kotlin and Swift wire codecs internal inside transport", () => {
  const plan = buildGenerationPlan(buildIR([sample]), ["Sample"]);
  const protoKt = emitKotlinProtocol(plan, constants);
  const transportKt = emitKotlinTransport(plan, constants);
  const protoSwift = emitSwiftProtocol(plan, constants);
  const transportSwift = emitSwiftTransport(plan, constants);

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

  expect(protoSwift).not.toContain("JsonValue");
  expect(protoSwift).not.toContain("JsonStreamWriter");
  expect(transportSwift).toContain("#if !MOBILEUSE_SINGLE_MODULE");
  expect(transportSwift).toContain("internal enum GeneratedWireCodec");
  expect(transportSwift).toContain(
    "internal static func encodeSample(_ value: Sample) -> JsonValue",
  );
  expect(transportSwift).toContain(
    "internal static func decodeSample(_ value: JsonValue) throws -> Sample",
  );
  expect(transportSwift).toContain(
    "internal static func writeSample(_ value: Sample, to writer: inout JsonStreamWriter) throws",
  );
  expect(transportSwift).toContain("guard keysSample.isSuperset(of: obj.keys) else");
  expect(transportSwift).not.toContain("public ");
  expect(transportSwift).not.toContain("package ");
});

it("splits Kotlin protocol DTOs, transport wire/dispatcher, and Flutter bridge cleanly and emits strongly typed Swift", () => {
  const ir = buildIR([...PROTOCOL_SCHEMAS, FlutterSnapshotNodeSchema, FlutterSnapshotSchema]);
  const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"], SDK_MODULES);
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
  expect(plan.iosRpcModules.map((m) => m.name)).toEqual(["ui", "runtime"]);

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
    "fun descriptors(hasEvalService: Boolean, hasFlutterEvalService: Boolean): List<ModuleDescriptor>",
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

  const swiftProto = emitSwiftProtocol(plan, constants);
  expect(swiftProto).toContain("public enum ExtValue: Equatable, Sendable");
  expect(swiftProto).toContain("public struct HostExtensions: Equatable, Sendable");
  expect(swiftProto).toContain("public var ext: HostExtensions?");
  expect(swiftProto).toContain("public enum EvalData: Equatable, Sendable");
  expect(swiftProto).toContain("case handle(EvalHandle)");
  expect(swiftProto).toContain("case summary(EvalValueSummary)");
  expect(swiftProto).toContain("public let value: EvalData");
  expect(swiftProto).toContain("public init(\n        value: EvalData\n    )");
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
    "JsonStreamWriter",
    "RpcFrame",
    "FlutterSnapshotPayload",
    "Codable",
    "Encodable",
    "Decodable",
    "jsonValue",
    "writeJson",
    "encodeRpcSuccessResponse",
    "encodedBytes",
  ]) {
    expect(swiftProto).not.toContain(forbidden);
  }

  const swiftTransport = emitSwiftTransport(plan, constants);
  expect(swiftTransport).toContain("#if !MOBILEUSE_SINGLE_MODULE");
  expect(swiftTransport).toContain("internal enum RpcMessage: Equatable, Sendable");
  expect(swiftTransport).toContain("internal struct RpcRequest: Equatable, Sendable");
  expect(swiftTransport).toContain("internal struct RpcError: Equatable, Sendable");
  expect(swiftTransport).toContain("internal enum GeneratedWireCodec");
  expect(swiftTransport).toContain("internal protocol GeneratedRpcHandler");
  expect(swiftTransport).toContain("internal enum GeneratedDispatcher");
  expect(swiftTransport).toContain(
    "descriptors(hasUiService: Bool, hasFlutterEvalService: Bool) -> [ModuleDescriptor]",
  );
  expect(swiftTransport).toContain("encodeRpcSuccessResponse");
  expect(swiftTransport).toContain("try writeEvalHandle(value, to: &writer)");
  expect(swiftTransport).toContain("try writeEvalValueSummary(value, to: &writer)");
  expect(swiftTransport).not.toContain("public ");
  expect(swiftTransport).not.toContain("package ");
  expect(swiftTransport).not.toContain("FlutterSnapshotPayload");

  const swiftFlutter = emitSwiftFlutterBridge(plan, constants);
  expect(swiftFlutter).toContain("#if !MOBILEUSE_SINGLE_MODULE");
  expect(swiftFlutter).toContain("internal struct FlutterDecodeError: Error, Equatable, Sendable");
  expect(swiftFlutter).toContain("internal struct FlutterSnapshotPayload: Sendable");
  expect(swiftFlutter).toContain(`internal static let channel = "${FlutterChannel.channel}"`);
  expect(swiftFlutter).toContain(`internal static let method = "${FlutterChannel.snapshot}"`);
  expect(swiftFlutter).toContain(`internal static let ready = "${FlutterChannel.ready}"`);
  expect(swiftFlutter).toContain("private enum FlutterJsonValue: Decodable");
  expect(swiftFlutter).not.toContain("MobileUseTransport");
  expect(swiftFlutter).not.toContain("public ");
  expect(swiftFlutter).not.toContain("package ");
});

it("preserves Swift transport RPC envelope restrictions and Dart private channel encoding", () => {
  const fullPlan = buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), []);
  const swiftProto = emitSwiftProtocol(fullPlan, constants);
  const swiftTransport = emitSwiftTransport(fullPlan, constants);

  expect(swiftProto).toContain("public struct EvalValue: Equatable, Sendable {");
  expect(swiftProto).toContain("public init(\n        value: EvalData\n    )");
  expect(swiftTransport).toContain("internal let params: [String: JsonValue]?");
  expect(swiftTransport).toContain(
    "internal init(\n        code: ErrorCode,\n        message: String,\n        data: [String: JsonValue]?\n    )",
  );

  const dart = emitDart(buildGenerationPlan(buildIR(FLUTTER_CHANNEL_SCHEMAS), []), constants);
  expect(dart).toContain(`const _channel = OptionalMethodChannel('${FlutterChannel.channel}');`);
  expect(dart).toContain("String _encodeSnapshot(FlutterSnapshot snapshot) =>");
  expect(dart).toContain("return _encodeSnapshot(await capture(usePoints, flat));");
  expect(dart).toContain("enum ErrorCode implements _WireValue {");
  expect(dart).toContain("staleRef('STALE_REF'),");
  expect(dart).toContain(
    "void writeEvalValue(StringBuffer out, void Function(StringBuffer out) writeValue)",
  );
  expect(dart).toContain(
    "void writeEvalHandle(StringBuffer out, {required String handle, required String type})",
  );
  expect(dart).toContain(
    "void writeEvalValueSummary(StringBuffer out, {required String type, required String description})",
  );
  expect(dart).toContain("int? pinTtlMs;");
  expect(dart).toContain(
    `if (call.method == '${FlutterChannel.evalResolve}' && evalResolve != null)`,
  );
  expect(dart).toContain(
    `if (call.method == '${FlutterChannel.evalRelease}' && evalRelease != null)`,
  );
  expect(dart).not.toMatch(/\bencodeSnapshot\b/);
  expect(dart).not.toContain("MethodChannel channel,");
  expect(dart).not.toContain("@visibleForTesting");
});

describe("buildStreamContext", () => {
  it("throws when a shapeUnion is reachable from stream roots", () => {
    const defs: TypeDef[] = [
      {
        kind: "object",
        name: "Root",
        fields: [{ name: "u", type: { kind: "ref", name: "U" }, required: true, nullable: false }],
      },
      {
        kind: "shapeUnion",
        name: "U",
        variants: [{ memberName: "A", requiredKeys: ["a"], forbiddenKeys: [] }],
      },
    ];
    expect(() => buildStreamContext(defs, ["Root"])).toThrow(/shapeUnion/);
  });

  it("throws when a self-recursive object lacks an always-present leading field", () => {
    const defs: TypeDef[] = [
      {
        kind: "object",
        name: "Node",
        fields: [
          { name: "label", type: { kind: "string" }, required: false, nullable: false },
          {
            name: "children",
            type: { kind: "array", item: { kind: "ref", name: "Node" } },
            required: false,
            nullable: false,
          },
        ],
      },
    ];
    expect(() => buildStreamContext(defs, ["Node"])).toThrow(/always-present/);
  });

  it("throws when a self-recursive object is referenced directly as a non-array field", () => {
    const defs: TypeDef[] = [
      {
        kind: "object",
        name: "Root",
        fields: [
          { name: "node", type: { kind: "ref", name: "Node" }, required: true, nullable: false },
        ],
      },
      {
        kind: "object",
        name: "Node",
        fields: [
          { name: "id", type: { kind: "int" }, required: true, nullable: false },
          {
            name: "children",
            type: { kind: "array", item: { kind: "ref", name: "Node" } },
            required: false,
            nullable: false,
          },
        ],
      },
    ];
    expect(() => buildStreamContext(defs, ["Root"])).toThrow(/referenced as an array/);
  });
});

describe("schema-driven RPC module planning and dispatcher emission", () => {
  it("derives Android and iOS RPC modules, structured errorData, and typed dispatchers from schema definitions", () => {
    const customParams = Type.Object(
      { target: Type.String() },
      { $id: "CustomCheckParams", additionalProperties: false },
    );
    const customResult = Type.Object(
      { ok: Type.Boolean() },
      { $id: "CustomCheckResult", additionalProperties: false },
    );
    const customReason = Type.Union([Type.Literal("bad_input"), Type.Literal("not_ready")], {
      $id: "CustomErrorReason",
    });
    const customErrorData = Type.Object(
      { reason: customReason },
      { $id: "CustomErrorData", additionalProperties: false },
    );
    const customModules: RpcModuleInput[] = [
      ...SDK_MODULES,
      {
        key: "DIAG",
        name: "diag",
        version: 2,
        platforms: {
          android: {
            optional: true,
            serviceName: "diagService",
            serviceType: "DiagService",
            contextKind: "request",
          },
          ios: {
            optional: true,
            serviceName: "diagService",
          },
        },
        methods: [
          {
            key: "CHECK",
            name: "check",
            params: customParams,
            result: customResult,
            platforms: ["android", "ios"],
            streaming: false,
            invalidArgsMessage: "Invalid diag check",
            invalidArgsErrorData: {
              schema: customErrorData,
              fields: {
                reason: { enumSchema: customReason, value: "bad_input" },
              },
            },
          },
        ],
      },
    ];

    const ir = buildIR([
      ...PROTOCOL_SCHEMAS,
      customParams,
      customResult,
      customReason,
      customErrorData,
    ]);
    const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"], customModules);

    const evalMethod = plan.rpcModules
      .find((m) => m.name === "runtime")
      ?.methods.find((m) => m.name === "eval");
    expect(evalMethod?.invalidArgsErrorData).toEqual({
      typeName: "EvalErrorData",
      fields: [{ name: "execution", enumType: "EvalExecution", wireValue: "not_started" }],
    });

    const diagAndroid = plan.rpcModules.find((m) => m.name === "diag");
    const diagIos = plan.iosRpcModules.find((m) => m.name === "diag");
    expect(diagAndroid?.methods[0]).toMatchObject({
      name: "check",
      methodConst: "DIAG_CHECK",
      shortConst: "DIAG_CHECK_METHOD",
      paramsType: "CustomCheckParams",
      resultType: "CustomCheckResult",
      serviceHandler: "check",
    });
    expect(diagIos?.methods[0]).toMatchObject({
      name: "check",
      methodConst: "DIAG_CHECK",
      shortConst: "DIAG_CHECK_METHOD",
      paramsType: "CustomCheckParams",
      resultType: "CustomCheckResult",
      serviceHandler: "handleDiagCheck",
    });

    const kotlinTransport = emitKotlinTransport(plan, constants);
    expect(kotlinTransport).toContain("EvalErrorData(execution = EvalExecution.NOT_STARTED)");
    expect(kotlinTransport).toContain("CustomErrorData(reason = CustomErrorReason.BAD_INPUT)");
    expect(kotlinTransport).toContain(
      "internal fun decodeCustomCheckParams(params: Map<String, JsonValue>?): CustomCheckParams =",
    );
    expect(kotlinTransport).toContain("val result: CustomCheckResult = service.check(");
    expect(kotlinTransport).toContain(
      "RpcSuccessResponse(request.id, GeneratedWireCodec.encodeCustomCheckResult(result))",
    );
    expect(kotlinTransport).toContain(
      "hasEvalService: Boolean, hasFlutterEvalService: Boolean, hasDiagService: Boolean",
    );
    expect(kotlinTransport).toContain("flutterEvalService: FlutterEvalService?,");
    expect(kotlinTransport).toContain("diagService: DiagService?,");

    const swiftTransport = emitSwiftTransport(plan, constants);
    expect(swiftTransport).toContain(
      "func handleDiagCheck(id: String, params: CustomCheckParams) throws -> GeneratedRpcOutcome<CustomCheckResult, Deferred>",
    );
    expect(swiftTransport).toContain("case ProtocolMethods.diagCheck:");
    expect(swiftTransport).toContain("GeneratedWireCodec.encodeCustomCheckResult(result)");
    expect(swiftTransport).toContain(
      "hasUiService: Bool, hasFlutterEvalService: Bool, hasDiagService: Bool",
    );
  });

  it("declares optional Flutter eval methods only when flutterEvalService is present", () => {
    const ir = buildIR([...PROTOCOL_SCHEMAS, FlutterSnapshotNodeSchema, FlutterSnapshotSchema]);
    const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"], SDK_MODULES);
    const kotlinTransport = emitKotlinTransport(plan, constants);
    const swiftTransport = emitSwiftTransport(plan, constants);
    const kotlinFlutter = emitKotlinFlutterBridge(plan, constants);
    const swiftFlutter = emitSwiftFlutterBridge(plan, constants);

    expect(plan.flutterEval?.paramsTypes.map((t) => t.name)).toEqual([
      "EvalUnbound",
      "EvalNode",
      "EvalObject",
      "EvalTarget",
      "FlutterEvalResolveParams",
      "FlutterEvalReleaseParams",
    ]);
    expect(plan.flutterEval?.resultTypes.map((t) => t.name)).toEqual([
      "FlutterEvalResolveResult",
      "FlutterEvalReleaseResult",
    ]);
    expect(
      plan.rpcModules
        .find((m) => m.name === "runtime")
        ?.serviceGroups.map((g) => ({
          serviceName: g.serviceName,
          optional: g.optional,
          methods: g.methods.map((m) => m.name),
        })),
    ).toEqual([
      { serviceName: "evalService", optional: true, methods: ["eval"] },
      {
        serviceName: "flutterEvalService",
        optional: true,
        methods: ["flutterResolve", "flutterRelease"],
      },
    ]);
    expect(kotlinTransport).toContain("if (hasFlutterEvalService) {");
    expect(kotlinTransport).toContain("ProtocolMethods.RUNTIME_FLUTTER_RESOLVE_METHOD");
    expect(kotlinTransport).toContain("ProtocolMethods.RUNTIME_FLUTTER_RELEASE_METHOD");
    expect(swiftTransport).toContain("if hasFlutterEvalService {");
    expect(swiftTransport).toContain("ProtocolMethods.runtimeFlutterResolveMethod");
    expect(swiftTransport).toContain("ProtocolMethods.runtimeFlutterReleaseMethod");
    expect(kotlinFlutter).toContain("internal object FlutterEvalPayload");
    expect(kotlinFlutter).toContain(
      `const val EVAL_RESOLVE: String = "${FlutterChannel.evalResolve}"`,
    );
    expect(kotlinFlutter).toContain(
      `const val EVAL_RELEASE: String = "${FlutterChannel.evalRelease}"`,
    );
    expect(swiftFlutter).toContain("internal enum FlutterEvalPayload");
    expect(swiftFlutter).toContain(
      `internal static let evalResolve = "${FlutterChannel.evalResolve}"`,
    );
    expect(swiftFlutter).toContain(
      `internal static let evalRelease = "${FlutterChannel.evalRelease}"`,
    );
    expect(swiftFlutter).toContain(
      "internal static func encodeResolveParams(_ value: FlutterEvalResolveParams) -> String",
    );
    expect(swiftFlutter).toContain(
      "internal static func decodeResolveResult(_ json: String) throws -> FlutterEvalResolveResult",
    );
    expect(swiftFlutter).toContain(
      "internal static func encodeReleaseParams(_ value: FlutterEvalReleaseParams) -> String",
    );
    expect(swiftFlutter).toContain(
      "internal static func decodeReleaseResult(_ json: String) throws -> FlutterEvalReleaseResult",
    );
  });
});
