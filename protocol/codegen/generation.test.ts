import { Type } from "@sinclair/typebox";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  FLUTTER_CHANNEL_SCHEMAS,
  FLUTTER_EVAL_EXTENSION,
  FlutterChannel,
  FlutterEvalCloseParamsSchema,
  FlutterSnapshotNodeSchema,
  FlutterSnapshotSchema,
  FlutterSourceTableSchema,
  PROTOCOL_SCHEMAS,
  SDK_MODULES,
} from "../schema/index.ts";
import { emitDart } from "./emit-dart.ts";
import { buildIR, type TypeDef } from "./ir.ts";
import { emitKotlinFlutterBridge } from "./kotlin/flutter.ts";
import { emitKotlinProtocol } from "./kotlin/model.ts";
import { emitKotlinTestPeer, emitKotlinTransport } from "./kotlin/transport.ts";
import { buildGenerationPlan, type RpcModuleInput } from "./plan.ts";
import { buildStreamContext } from "./stream.ts";
import { emitSwiftFlutterBridge } from "./swift/flutter.ts";
import { emitSwiftProtocol } from "./swift/model.ts";
import { emitSwiftTestPeer, emitSwiftTransport } from "./swift/transport.ts";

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
  flutter: FlutterChannel,
};

it("propagates renamed fields to all three wire formats", () => {
  for (const [field, absent] of [
    ["noBox", "missingBox"],
    ["missingBox", "noBox"],
  ] as const) {
    const schema = Type.Object(
      { [field]: Type.Optional(Type.Boolean()) },
      { $id: "FlutterNodeInfo" },
    );
    const plan = buildGenerationPlan(buildIR([schema]), ["FlutterNodeInfo"]);
    const kotlin = emitKotlinTransport(plan, constants);
    const swift = emitSwiftTransport(plan, constants);
    const dart = emitDart(plan, constants);
    for (const source of [kotlin, swift, dart]) expect(source).not.toContain(absent);
    expect(kotlin).toContain(`map["${field}"]`);
    expect(kotlin).toContain(`obj.entries["${field}"]`);
    expect(swift).toContain(`fields["${field}"]`);
    expect(swift).toContain(`optional("${field}", in: obj)`);
    expect(dart).toContain(`if (${field} != null) '${field}': ${field}`);
  }
});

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
  expect(kotlinTransport).toContain(String.raw`writer.byte(0x7B)
        writer.optional("\"label\":", value.label) { writer.string(it) }
        writer.key("\"kind\":")
        writer.string("示例")
        writer.raw(",\"count\":")
        writer.int(value.count)
        writer.byte(0x7D)`);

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
  expect(swiftTransport).toContain(`writer.byte(0x7B)
        try writer.optional(#""label":"#, value.label) { field, writer in writer.string(field) }
        writer.key(#""kind":"示例""#)
        writer.raw(#","count":"#)
        writer.int(value.count)
        writer.byte(0x7D)`);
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
      /writer\.byte\(0x7B\)\s+(?:try )?writer\.optional\([^\n]*, value\.flag\) \{ (?:field, writer in )?writer\.bool\((?:it|field)\) \}\s+writer\.byte\(0x7D\)/,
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
  expect(transportKt).toContain('private val keysSample = setOf("label", "kind", "count")');
  expect(transportKt).toContain('val obj = strictObject(value, "Sample", keysSample)');
  expect(transportKt).toContain("if (!keys.containsAll(obj.entries.keys))");
  expect(transportKt).toContain('requireLiteral(obj, "Sample", "kind", "示例")');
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
  expect(transportSwift).toContain(
    'private static let keysSample: Set<String> = ["label", "kind", "count"]',
  );
  expect(transportSwift).toContain('let obj = try strictObject(value, "Sample", keysSample)');
  expect(transportSwift).toContain("guard keys.isSuperset(of: obj.keys) else");
  expect(transportSwift).toContain('try requireLiteral(obj, "Sample", "kind", "示例")');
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
    ownerType: "EvalValue",
    valueField: "value",
    handlesField: "handles",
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
  expect(plan.transport.android.modules.map((m) => m.name)).toEqual(["ui", "runtime", "input"]);
  expect(plan.transport.ios.modules.map((m) => m.name)).toEqual(["ui", "runtime", "input"]);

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
    "fun descriptors(hasEvalService: Boolean, hasFlutterEvalService: Boolean, hasInputService: Boolean): List<ModuleDescriptor>",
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
  expect(swiftProto).toContain(
    "public init(\n        value: EvalData,\n        handles: [String]\n    )",
  );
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
    "descriptors(hasUiService: Bool, hasFlutterEvalService: Bool, hasInputService: Bool) -> [ModuleDescriptor]",
  );
  expect(swiftTransport).toContain(
    "func handleInputType(id: String, params: InputTypeParams) throws -> GeneratedRpcOutcome<InputEditResult, Deferred>",
  );
  expect(swiftTransport).toContain(
    "func handleInputFill(id: String, params: InputFillParams) throws -> GeneratedRpcOutcome<InputEditResult, Deferred>",
  );
  expect(swiftTransport).toContain(
    "func handleInputPerformEditorAction(id: String, params: InputPerformEditorActionParams) throws -> GeneratedRpcOutcome<InputEditResult, Deferred>",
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
  expect(swiftProto).toContain(
    "public init(\n        value: EvalData,\n        handles: [String]\n    )",
  );
  // Stored lets with no defaults make even the optional fields required arguments.
  for (const [name, fields] of Object.entries({
    RpcError: ["code: ErrorCode", "message: String", "data: [String: JsonValue]?"],
    RpcRequest: ["id: String", "method: String", "params: [String: JsonValue]?", "timeoutMs: Int?"],
    RpcSuccessResponse: ["id: String", "result: JsonValue"],
    RpcErrorResponse: ["id: String", "error: RpcError"],
    RpcCancel: ["id: String"],
    RpcEvent: ["method: String", "params: [String: JsonValue]?"],
  })) {
    const members = fields.map((field) => `    internal let ${field}`).join("\n");
    expect(swiftTransport).toContain(
      `internal struct ${name}: Equatable, Sendable {\n${members}\n}`,
    );
  }

  const dart = emitDart(buildGenerationPlan(buildIR(FLUTTER_CHANNEL_SCHEMAS), []), constants);
  expect(dart).toContain(`const _channel = OptionalMethodChannel('${FlutterChannel.channel}');`);
  expect(dart).toContain("String _encodeWire(_WireValue value) =>");
  expect(dart).toContain("return _encodeWire(await capture(usePoints, flat));");
  expect(dart).toContain("return _encodeWire(await evalResolve(params));");
  expect(dart).toContain("return _encodeWire(await evalRelease(params));");
  expect(dart).toContain("return _encodeWire(await evalClose(params));");
  expect(dart).toContain(`const flutterEvalExtension = '${FLUTTER_EVAL_EXTENSION}';`);
  expect(dart).toContain("FlutterEvalExtensionParams decodeFlutterEvalExtensionParams(");
  expect(dart).toContain("String encodeFlutterEvalExtensionError(FlutterEvalExtensionError error)");
  expect(dart).toContain("enum ErrorCode implements _WireValue {");
  expect(dart).toContain("staleRef('STALE_REF'),");
  expect(dart).toContain("final class EvalDataWriter {");
  expect(dart).toContain("EvalDataWriter._();");
  expect(dart).toContain("static String encode(void Function(EvalDataWriter) write)");
  expect(dart).toContain("return writer._finish();");
  expect(dart).not.toContain("consumePin");
  expect(dart).not.toContain("StringBuffer out");
  expect(dart).toContain("void writeEvalHandle({required String handle, required String type})");
  expect(dart).toContain(
    "void writeEvalValueSummary({required String type, required String description})",
  );
  expect(dart).toContain("int? pinTtlMs;");
  expect(dart).toContain(
    "Future<EvalReleaseResult> Function(EvalReleaseParams params)? evalRelease,",
  );
  expect(dart).toContain(
    `if (call.method == '${FlutterChannel.evalResolve}' && evalResolve != null)`,
  );
  expect(dart).toContain(
    `if (call.method == '${FlutterChannel.evalRelease}' && evalRelease != null)`,
  );
  expect(dart).not.toContain("_encodeSnapshot");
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
  it("requires serviceType on Android module and method service declarations", () => {
    type Untyped = { android: { serviceName: string; optional: boolean } };
    expectTypeOf<Untyped>().not.toExtend<RpcModuleInput["platforms"]>();
    expectTypeOf<Untyped>().not.toExtend<RpcModuleInput["methods"][number]["service"]>();
  });

  it.each(["module", "method"])("requires a concrete Android serviceType on each %s", (source) => {
    const ir = buildIR(PROTOCOL_SCHEMAS);
    const ui = SDK_MODULES.find((mod) => mod.key === "UI");
    expect.assert(ui);
    const service = { optional: false, serviceName: "customReader", serviceType: "TreeReader" };
    const modules: RpcModuleInput[] = [
      {
        ...ui,
        platforms: source === "module" ? { android: service } : ui.platforms,
        methods: ui.methods.map((method) =>
          source === "method" ? { ...method, service: { android: service } } : method,
        ),
      },
    ];
    const generate = () => buildGenerationPlan(ir, ["UiGetTreeResult"], modules);
    const kotlin = emitKotlinTransport(generate(), constants);
    expect(kotlin).toContain("import io.github.mimichunterz.mobileuse.core.TreeReader");
    expect(kotlin.match(/customReader: TreeReader,/g)).toHaveLength(1);
    expect(kotlin.match(/customReader\.getTree\(params, RequestContext\(/g)).toHaveLength(1);
    expect(kotlin.match(/customReader\.locate\(params, RequestContext\(/g)).toHaveLength(1);
    expect(kotlin).toContain("internal suspend fun dispatchEncoded(");
    expect(kotlin).not.toContain("internal suspend fun dispatch(");
    expect(kotlin).toContain("val bytes = GeneratedWireCodec.encodeRpcSuccessResponse(");
    expect(kotlin).toContain("RpcSuccessResponse(id, encodeUiLocateResult(value))");
    expect(kotlin).toMatch(
      /val result: UiLocateResult = customReader\.locate\([^\n]+\n +GeneratedWireCodec\.encodeMessage\(GeneratedWireCodec\.asResponse\(result, request\.id\)\)/,
    );
    for (const invalid of ["", "   "]) {
      service.serviceType = invalid;
      expect(generate).toThrow(/Android serviceType is required for ui/);
    }
    // The generator also runs directly under Node, without a type-checking step.
    Reflect.deleteProperty(service, "serviceType");
    expect(generate).toThrow(/Android serviceType is required for ui/);
  });

  it("only streams tree responses and preserves normal codecs for shared dependencies", () => {
    const ir = buildIR(PROTOCOL_SCHEMAS);
    const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"], SDK_MODULES);
    const swift = emitSwiftTransport(plan, constants);
    expect(swift).toContain(
      "func handleUiGetTree(id: String, params: UiGetTreeParams) throws -> Deferred",
    );
    expect(swift).toContain("return .deferred(try handler.handleUiGetTree(");
    for (const sdk of [emitKotlinTransport(plan, constants), swift]) {
      expect(sdk).not.toContain("encodeUiGetTreeResult(");
      expect(sdk).not.toContain("encodeRawNode(");
      expect(sdk).not.toContain("encodePageNode(");
      expect(sdk).toContain("writeUiGetTreeResult(");
      expect(sdk).toContain("writeRawNodeHeader(");
      expect(sdk).toContain("writePageNodeHeader(");
      for (const type of ["ScreenInfo", "EvalValue"]) {
        expect(sdk).toContain(`encode${type}(`);
        expect(sdk).toContain(`write${type}(`);
      }
    }
    for (const peer of [emitKotlinTestPeer(plan), emitSwiftTestPeer(plan)]) {
      expect(peer).toContain("decodeUiGetTreeResult(");
      expect(peer).toContain("encodeRawNode(");
      expect(peer).not.toContain("encodeUiGetTreeResult(");
      expect(peer).not.toContain("writeRawNodeHeader");
    }

    const ui = SDK_MODULES.find((mod) => mod.key === "UI");
    const tree = ui?.methods.find((method) => method.streaming);
    expect.assert(ui && tree);
    const modules = [
      { ...ui, methods: [...ui.methods, { ...tree, key: "COPY", name: "copy", streaming: false }] },
    ];
    const shared = buildGenerationPlan(ir, ["UiGetTreeResult"], modules);
    for (const code of [
      emitKotlinTransport(shared, constants),
      emitSwiftTransport(shared, constants),
    ]) {
      expect(code).toContain("encodeUiGetTreeResult(");
      expect(code).toContain("encodeRawNode(");
      expect(code).toContain("writeUiGetTreeResult(");
    }
  });

  it("gives dynamic fields only the directions used by their owning payload", () => {
    const ir = buildIR(PROTOCOL_SCHEMAS);
    const roots = ["UiGetTreeResult", "EvalValue"];
    const plan = buildGenerationPlan(ir, roots, SDK_MODULES);
    for (const sdk of [emitKotlinTransport(plan, constants), emitSwiftTransport(plan, constants)]) {
      expect(sdk).toContain("writeHostExtensions(");
      expect(sdk).toContain("writeExtValue(");
      expect(sdk).toContain("writeEvalData(");
      expect(sdk).toContain("encodeEvalData(");
      expect(sdk).not.toContain("decodeEvalData(");
      for (const name of ["ExtValue", "HostExtensions"]) {
        expect(sdk).not.toContain(`encode${name}(`);
        expect(sdk).not.toContain(`decode${name}(`);
      }
    }
    for (const peer of [emitKotlinTestPeer(plan), emitSwiftTestPeer(plan)]) {
      expect(peer).toContain("decodeEvalData(");
      expect(peer).not.toContain("encodeEvalData(");
      expect(peer).toContain("decodeExtValue(");
      expect(peer).toContain("encodeExtValue(");
      expect(peer).not.toContain("writeExtValue(");
    }

    // An ordinary request and response that use the same fields need both directions in the SDK.
    const ui = SDK_MODULES.find((mod) => mod.key === "UI");
    const tree = ui?.methods.find((method) => method.streaming);
    expect.assert(ui && tree);
    const copy = { ...tree, key: "COPY", name: "copy", params: tree.result, streaming: false };
    const shared = buildGenerationPlan(ir, roots, [{ ...ui, methods: [...ui.methods, copy] }]);
    for (const sdk of [
      emitKotlinTransport(shared, constants),
      emitSwiftTransport(shared, constants),
    ]) {
      expect(sdk).toContain("decodeExtValue(");
      expect(sdk).toContain("encodeExtValue(");
      expect(sdk).toContain("writeExtValue(");
    }
    for (const peer of [emitKotlinTestPeer(shared), emitSwiftTestPeer(shared)]) {
      expect(peer).not.toContain("decodeExtValue(");
      expect(peer).not.toContain("encodeExtValue(");
    }
  });

  it("limits transport codecs to each platform and follows new RPC dependencies", () => {
    const ir = buildIR(PROTOCOL_SCHEMAS);
    const plan = buildGenerationPlan(ir, [], SDK_MODULES);
    for (const { sdk, test } of Object.values(plan.transport)) {
      const find = (list: typeof sdk, name: string) => list.find(({ def }) => def.name === name);
      expect(find(sdk, "SessionWelcomeParams")).toMatchObject({ decode: true, encode: false });
      expect(find(sdk, "SessionHelloParams")).toMatchObject({ decode: false, encode: true });
      expect(find(sdk, "RpcMessage")).toMatchObject({ decode: true, encode: true });
      for (const { def, encode, decode } of sdk) {
        const peer = find(test, def.name);
        if (encode && decode) expect(peer).toBeUndefined();
        else expect(peer).toEqual({ def, encode: !encode, decode: !decode });
      }
    }
    const kotlin = emitKotlinTransport(plan, constants);
    const swift = emitSwiftTransport(plan, constants);
    for (const code of [kotlin, swift]) {
      expect(code).not.toContain("encodeFlutterSourceTable");
      expect(code).not.toContain("decodeFlutterSourceSite");
      expect(code).toContain("encodeEvalHandle");
      expect(code).toContain("encodeEvalValueSummary");
      expect(code).toContain("decodeSessionWelcomeParams");
      expect(code).toContain("encodeSessionHelloParams");
    }
    for (const code of [kotlin, swift]) {
      expect(code).not.toContain("encodeSessionWelcomeParams");
      expect(code).not.toContain("decodeSessionHelloParams");
      expect(code).not.toContain("decodeRawNode");
      expect(code).toContain("decodeRpcMessage");
      expect(code).toContain("encodeRpcMessage");
    }
    for (const peer of [emitSwiftTestPeer(plan), emitKotlinTestPeer(plan)]) {
      expect(peer).toContain("encodeSessionWelcomeParams");
      expect(peer).toContain("decodeSessionHelloParams");
      expect(peer).toContain("decodeRawNode");
      expect(peer).not.toContain("encodeRpcMessage");
      expect(peer).not.toContain("decodeRpcMessage");
    }
    expect(plan.transport.android.responses).not.toContain("IosEvalResolveResult");
    expect(plan.transport.ios.responses).toContain("IosEvalResolveResult");
    expect(kotlin.match(/fun asResponse\(value: InputEditResult,/g)).toHaveLength(1);
    expect(swift.match(/func asResponse\(_ value: InputEditResult,/g)).toHaveLength(1);
    expect(swift).toContain("decodeIosEvalExecuteParams");
    expect(kotlin).not.toContain("decodeIosEvalExecuteParams");
    expect(kotlin).toContain("decodeAndroidEvalParams");
    expect(swift).not.toContain("decodeAndroidEvalParams");
    for (const code of [kotlin, swift]) {
      expect(code).toContain("decodeInputTypeParams");
      expect(code).toContain("decodeInputFillParams");
      expect(code).toContain("decodeInputPerformEditorActionParams");
      expect(code).toContain("encodeInputEditResult");
      expect(code).toContain("encodeInputEditErrorData");
    }
    expect(swift).toContain(
      '_ = try strictObject(value, "InputPerformEditorActionParams", keysInputPerformEditorActionParams)',
    );
    expect(kotlin).toContain("service.performEditorAction(params, callerActive)");
    expect(kotlin).toContain("InputEditErrorData(delivery = InputEditFailure.NOT_SENT)");

    const ui = SDK_MODULES.find((mod) => mod.key === "UI");
    expect.assert(ui);
    const methods = [
      ...ui.methods,
      {
        key: "SOURCES",
        name: "sources",
        params: FlutterEvalCloseParamsSchema,
        result: FlutterSourceTableSchema,
        platforms: ["android"] as const,
        streaming: false,
        invalidArgsMessage: "Invalid source request",
      },
    ];
    const extended = buildGenerationPlan(ir, [], [{ ...ui, methods }]);
    const android = emitKotlinTransport(extended, constants);
    expect(android).toContain("decodeFlutterEvalCloseParams");
    expect(android).toContain("encodeFlutterSourceTable");
    expect(android).not.toContain("decodeFlutterSourceSite");
    const peer = emitKotlinTestPeer(extended);
    expect(peer).toContain("decodeFlutterSourceSite");
    expect(peer).toContain("decodeFlutterSourceTable");
    expect(peer).not.toContain("encodeFlutterSourceTable");
    expect(peer).not.toContain("decodeFlutterEvalCloseParams");
    expect(emitSwiftTransport(extended, constants)).not.toContain("encodeFlutterSourceTable");
  });

  it("rejects conflicting Android types for a shared service name", () => {
    const ui = SDK_MODULES.find((mod) => mod.key === "UI");
    expect.assert(ui?.platforms.android);
    const android = { ...ui.platforms.android, serviceType: "OtherService" };
    const methods = ui.methods.map((method) =>
      method.streaming ? { ...method, service: { android } } : method,
    );
    expect(() => buildGenerationPlan(buildIR(PROTOCOL_SCHEMAS), [], [{ ...ui, methods }])).toThrow(
      /Conflicting RPC service declarations for uiService/,
    );
  });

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

    const evalMethod = plan.transport.android.modules
      .find((m) => m.name === "runtime")
      ?.methods.find((m) => m.name === "eval");
    expect(evalMethod?.invalidArgsErrorData).toEqual({
      typeName: "EvalErrorData",
      fields: [{ name: "execution", enumType: "EvalExecution", wireValue: "not_started" }],
    });

    const diagAndroid = plan.transport.android.modules.find((m) => m.name === "diag");
    const diagIos = plan.transport.ios.modules.find((m) => m.name === "diag");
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
    expect(kotlinTransport).toContain("RpcSuccessResponse(id, encodeCustomCheckResult(value))");
    expect(kotlinTransport).toMatch(
      /val result: CustomCheckResult = service\.check\([^\n]+\n +GeneratedWireCodec\.encodeMessage\(GeneratedWireCodec\.asResponse\(result, request\.id\)\)/,
    );
    expect(kotlinTransport).toContain(
      "hasEvalService: Boolean, hasFlutterEvalService: Boolean, hasInputService: Boolean, hasDiagService: Boolean",
    );
    expect(kotlinTransport).toContain("flutterEvalService: FlutterEvalService?,");
    expect(kotlinTransport).toContain("diagService: DiagService?,");

    const swiftTransport = emitSwiftTransport(plan, constants);
    expect(swiftTransport).toContain(
      "func handleDiagCheck(id: String, params: CustomCheckParams) throws -> GeneratedRpcOutcome<CustomCheckResult, Deferred>",
    );
    expect(swiftTransport).toContain("case ProtocolMethods.diagCheck:");
    expect(swiftTransport).toContain("func asResponse(_ value: CustomCheckResult, id: String)");
    expect(kotlinTransport).toContain("fun asResponse(value: CustomCheckResult, id: String)");
    expect(swiftTransport).toContain("GeneratedWireCodec.encodeCustomCheckResult(result)");
    expect(swiftTransport).toContain(
      "hasUiService: Bool, hasFlutterEvalService: Bool, hasInputService: Bool, hasDiagService: Bool",
    );
  });

  it("reports an incomplete Flutter bridge contract at generation time", () => {
    const schemas = FLUTTER_CHANNEL_SCHEMAS.filter(
      (schema) => schema.$id !== "FlutterEvalResolveParams",
    );
    expect(() => buildGenerationPlan(buildIR(schemas), [])).toThrow(
      'Flutter evalResolve references unknown schema "FlutterEvalResolveParams"',
    );
    const missingError = FLUTTER_CHANNEL_SCHEMAS.filter(
      (schema) => schema.$id !== "FlutterEvalExtensionError",
    );
    expect(() => buildGenerationPlan(buildIR(missingError), [])).toThrow(
      "Incomplete Flutter eval extension contract",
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
      "EvalReleaseParams",
      "FlutterEvalResolveParams",
      "FlutterEvalCloseParams",
    ]);
    expect(plan.flutterEval?.resultTypes.map((t) => t.name)).toEqual([
      "EvalReleaseResult",
      "FlutterEvalResolveResult",
    ]);
    expect(
      plan.transport.android.modules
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
    expect(kotlinTransport).toContain(
      "val params = request.decode(GeneratedWireCodec::decodeFlutterEvalResolveRpcParams)",
    );
    expect(kotlinTransport).toMatch(
      /RpcRequest\.decode\([^)]*\(Map<String, JsonValue>\?\) -> T,[\s\S]*?read\(params\)\s+} catch \(_: ProtocolDecodeException\) {\s+throw invalid\(\)/,
    );
    expect(kotlinTransport).toContain("prepared.resolveFlutter(service, params, callerActive)");
    expect(kotlinTransport).toContain("service.flutterRelease(params, callerActive)");
    expect(kotlinTransport).not.toContain("prepared.sessionId");
    expect(swiftTransport).toContain(
      "func handleRuntimeFlutterResolve(id: String, params: FlutterEvalResolveRpcParams)",
    );
    expect(kotlinTransport).toContain("if (hasFlutterEvalService) {");
    expect(kotlinTransport).toContain("ProtocolMethods.RUNTIME_FLUTTER_RESOLVE_METHOD");
    expect(kotlinTransport).toContain("ProtocolMethods.RUNTIME_FLUTTER_RELEASE_METHOD");
    expect(swiftTransport).toContain("if hasFlutterEvalService {");
    expect(swiftTransport).toContain("ProtocolMethods.runtimeFlutterResolveMethod");
    expect(swiftTransport).toContain("ProtocolMethods.runtimeFlutterReleaseMethod");
    expect(kotlinFlutter).toContain("internal class FlutterEvalCall<T> private constructor(");
    expect(kotlinFlutter).toContain(
      `FlutterEvalCall("${FlutterChannel.evalResolve}", encodeFlutterEvalResolveParams(value))`,
    );
    expect(kotlinFlutter).toContain(
      `FlutterEvalCall("${FlutterChannel.evalRelease}", encodeEvalReleaseParams(value))`,
    );
    expect(kotlinFlutter).toContain(
      "internal fun release(value: EvalReleaseParams): FlutterEvalCall<EvalReleaseResult>",
    );
    expect(kotlinFlutter).not.toContain("internal fun encodeReleaseParams");
    expect(kotlinFlutter).not.toContain("internal fun decodeReleaseResult");
    expect(swiftFlutter).toContain("internal struct FlutterEvalCall<Result>");
    expect(swiftFlutter).toContain("private init(method: String, payload: String, decode:");
    expect(swiftFlutter).toContain(
      "static func resolve(_ value: FlutterEvalResolveParams) -> Self where Result == FlutterEvalResolveResult",
    );
    expect(swiftFlutter).toContain(
      `Self(method: "${FlutterChannel.evalResolve}", payload: encodeFlutterEvalResolveParams(value))`,
    );
    expect(swiftFlutter).toContain(
      "static func release(_ value: EvalReleaseParams) -> Self where Result == EvalReleaseResult",
    );
    expect(swiftFlutter).toContain(
      `Self(method: "${FlutterChannel.evalRelease}", payload: encodeEvalReleaseParams(value))`,
    );
  });

  it("aggregates interleaved service declarations into unique serviceGroups without duplicate branches", () => {
    const p = Type.Object(
      { x: Type.String() },
      { $id: "InterleavedParams", additionalProperties: false },
    );
    const r = Type.Object(
      { ok: Type.Boolean() },
      { $id: "InterleavedResult", additionalProperties: false },
    );
    const alpha = {
      android: {
        optional: true,
        serviceName: "alphaService",
        serviceType: "AlphaService",
        contextKind: "request" as const,
      },
      ios: { optional: true, serviceName: "alphaService" },
    };
    const beta = {
      android: {
        optional: true,
        serviceName: "betaService",
        serviceType: "BetaService",
        contextKind: "request" as const,
      },
      ios: { optional: true, serviceName: "betaService" },
    };
    const modules: RpcModuleInput[] = [
      {
        key: "MULTI",
        name: "multi",
        version: 1,
        platforms: alpha,
        methods: [
          {
            key: "A1",
            name: "a1",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: alpha,
            invalidArgsMessage: "bad a1",
          },
          {
            key: "B1",
            name: "b1",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: beta,
            invalidArgsMessage: "bad b1",
          },
          {
            key: "A2",
            name: "a2",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: alpha,
            invalidArgsMessage: "bad a2",
          },
          {
            key: "B2",
            name: "b2",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: beta,
            invalidArgsMessage: "bad b2",
          },
        ],
      },
    ];
    const plan = buildGenerationPlan(buildIR([p, r]), [], modules);
    const expectedGroups = [
      { serviceName: "alphaService", optional: true, methods: ["a1", "a2"] },
      { serviceName: "betaService", optional: true, methods: ["b1", "b2"] },
    ];
    for (const mod of [plan.transport.android.modules[0], plan.transport.ios.modules[0]]) {
      expect(
        mod?.serviceGroups.map((g) => ({
          serviceName: g.serviceName,
          optional: g.optional,
          methods: g.methods.map((m) => m.name),
        })),
      ).toEqual(expectedGroups);
    }
    const kotlinTransport = emitKotlinTransport(plan, constants);
    expect(kotlinTransport.match(/if \(hasAlphaService\) \{/g)).toHaveLength(1);
    expect(kotlinTransport.match(/if \(hasBetaService\) \{/g)).toHaveLength(1);

    const swiftTransport = emitSwiftTransport(plan, constants);
    expect(swiftTransport.match(/if hasAlphaService \{/g)).toHaveLength(1);
    expect(swiftTransport.match(/if hasBetaService \{/g)).toHaveLength(1);
  });

  it("omits tautological emptiness checks in descriptors when alwaysPresent is true and keeps them when all services are optional", () => {
    const p = Type.Object({ x: Type.String() }, { $id: "DescParams", additionalProperties: false });
    const r = Type.Object(
      { ok: Type.Boolean() },
      { $id: "DescResult", additionalProperties: false },
    );
    const requiredSvc = {
      android: {
        optional: false,
        serviceName: "coreService",
        serviceType: "CoreService",
        contextKind: "request" as const,
      },
      ios: { optional: false, serviceName: "coreService" },
    };
    const optA = {
      android: {
        optional: true,
        serviceName: "optAService",
        serviceType: "OptAService",
        contextKind: "request" as const,
      },
      ios: { optional: true, serviceName: "optAService" },
    };
    const optB = {
      android: {
        optional: true,
        serviceName: "optBService",
        serviceType: "OptBService",
        contextKind: "request" as const,
      },
      ios: { optional: true, serviceName: "optBService" },
    };
    const modules: RpcModuleInput[] = [
      {
        key: "MIXED",
        name: "mixed",
        version: 1,
        platforms: requiredSvc,
        methods: [
          {
            key: "CORE",
            name: "core",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            invalidArgsMessage: "bad core",
          },
          {
            key: "EXTRA",
            name: "extra",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: optA,
            invalidArgsMessage: "bad extra",
          },
        ],
      },
      {
        key: "OPTIONAL",
        name: "optional",
        version: 1,
        platforms: optA,
        methods: [
          {
            key: "ONE",
            name: "one",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: optA,
            invalidArgsMessage: "bad one",
          },
          {
            key: "TWO",
            name: "two",
            params: p,
            result: r,
            platforms: ["android", "ios"],
            streaming: false,
            service: optB,
            invalidArgsMessage: "bad two",
          },
        ],
      },
    ];
    const plan = buildGenerationPlan(buildIR([p, r]), [], modules);
    expect(plan.transport.android.modules.find((m) => m.name === "mixed")?.alwaysPresent).toBe(
      true,
    );
    expect(plan.transport.android.modules.find((m) => m.name === "optional")?.alwaysPresent).toBe(
      false,
    );
    expect(plan.transport.ios.modules.find((m) => m.name === "mixed")?.alwaysPresent).toBe(true);
    expect(plan.transport.ios.modules.find((m) => m.name === "optional")?.alwaysPresent).toBe(
      false,
    );

    const kotlinTransport = emitKotlinTransport(plan, constants);
    expect(kotlinTransport).not.toContain("mixedMethods.isNotEmpty()");
    expect(kotlinTransport).toContain(
      "add(ModuleDescriptor(name = ProtocolMethods.MIXED_MODULE, version = 1, methods = mixedMethods))",
    );
    expect(kotlinTransport).toContain("if (optionalMethods.isNotEmpty()) {");

    const swiftTransport = emitSwiftTransport(plan, constants);
    expect(swiftTransport).not.toContain("!mixedMethods.isEmpty");
    expect(swiftTransport).toContain(
      "list.append(ModuleDescriptor(name: ProtocolMethods.mixedModule, version: 1, methods: mixedMethods))",
    );
    expect(swiftTransport).toContain("if !optionalMethods.isEmpty {");
  });

  it("emits compile-time constant strings for literalString fields in Kotlin and Swift Flutter eval encoders", () => {
    const ir = buildIR([...PROTOCOL_SCHEMAS, FlutterSnapshotNodeSchema, FlutterSnapshotSchema]);
    const plan = buildGenerationPlan(ir, ["UiGetTreeResult", "EvalValue"], SDK_MODULES);
    const kotlinFlutter = emitKotlinFlutterBridge(plan, constants);
    const swiftFlutter = emitSwiftFlutterBridge(plan, constants);

    for (const tag of ["unbound", "node", "object"]) {
      expect(kotlinFlutter).toContain(`parts.add(${JSON.stringify(`"kind":"${tag}"`)})`);
      expect(kotlinFlutter).not.toContain(`FlutterJsonCodec.quote("${tag}")`);
      expect(swiftFlutter).toContain(`parts.append(#""kind":"${tag}""#)`);
      expect(swiftFlutter).not.toContain(`FlutterJsonCodec.quote("${tag}")`);
    }
    expect(kotlinFlutter).toContain("FlutterJsonCodec.quote(value.handle)");
    expect(swiftFlutter).toContain("FlutterJsonCodec.quote(value.handle)");
  });
});

describe("emitDart decoder generation", () => {
  const releaseParams = Type.Object(
    { pinId: Type.String() },
    { $id: "EvalReleaseParams", additionalProperties: false },
  );
  const releaseResult = Type.Object(
    { released: Type.Boolean() },
    { $id: "EvalReleaseResult", additionalProperties: false },
  );
  const resolveResult = Type.Object(
    { vmServiceUri: Type.String() },
    { $id: "FlutterEvalResolveResult", additionalProperties: false },
  );

  it("throws on unsupported Dart decode field types", () => {
    const cases = [
      { kind: "boolean", schema: Type.Boolean() },
      { kind: "double", schema: Type.Number() },
      { kind: "array", schema: Type.Array(Type.String()) },
    ];
    for (const { kind, schema } of cases) {
      const resolveParams = Type.Object(
        { unsupported: schema },
        { $id: "FlutterEvalResolveParams", additionalProperties: false },
      );
      const plan = buildGenerationPlan(
        buildIR([
          resolveParams,
          resolveResult,
          releaseParams,
          releaseResult,
          FlutterEvalCloseParamsSchema,
        ]),
        [],
      );
      expect(() => emitDart(plan, constants)).toThrow(
        `Unsupported Flutter channel decode field: ${kind}`,
      );
    }
  });

  it("decodes stringEnum fields by wireValue instead of enum name", () => {
    const stageEnum = Type.Union([Type.Literal("NOT_STARTED"), Type.Literal("IN_PROGRESS")], {
      $id: "EvalStage",
    });
    const resolveParams = Type.Object(
      { stage: stageEnum },
      { $id: "FlutterEvalResolveParams", additionalProperties: false },
    );
    const plan = buildGenerationPlan(
      buildIR([
        stageEnum,
        resolveParams,
        resolveResult,
        releaseParams,
        releaseResult,
        FlutterEvalCloseParamsSchema,
      ]),
      [],
    );
    const dart = emitDart(plan, constants);
    expect(dart).toContain("enum EvalStage implements _WireValue {");
    expect(dart).toContain("notStarted('NOT_STARTED'),");
    expect(dart).toContain("inProgress('IN_PROGRESS');");
    expect(dart).toContain("EvalStage _decodeEvalStage(Object? value) {");
    expect(dart).toContain("EvalStage.values.firstWhere((e) => e.wireValue == raw,");
    expect(dart).not.toContain("e.name == raw");
  });
});
