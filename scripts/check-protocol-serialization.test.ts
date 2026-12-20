import { afterAll, expect, it } from "vitest";
import { RawNodeSchema } from "../protocol/schema/index.ts";
import { checkSerialization } from "./check-protocol-serialization.ts";
import { createParser } from "./native-parser.ts";

const extIndex = Object.keys(RawNodeSchema.properties).indexOf("ext");

const swift = await createParser("swift");
const kotlin = await createParser("kotlin");
const dart = await createParser("dart");
afterAll(() => {
  dart.delete();
  swift.delete();
  kotlin.delete();
});

it("rejects manual Swift serializers and typed fields built in multiple steps", () => {
  for (const code of [
    "extension EvalHandle { var jsonValue: JsonValue { .null } }",
    'let value = JsonValue.object(["handle": .string(id), "type": .string(name)])',
    'func encode() -> JsonValue { var touch: [String: JsonValue] = [:]; touch["clip"] = value; return .object(touch) }',
    'func add() { ext?["gesture"] = binding.jsonValue }',
    'let node = RawNode(ext: ["touch": value])',
  ])
    expect(checkSerialization(swift, "Snapshot.swift", code), code).not.toHaveLength(0);
});

it("rejects Kotlin serializers, map factories and indexed writes", () => {
  for (const code of [
    "fun EvalHandle.toJson() = JsonNull",
    'fun make() { val data = buildMap { put("touch", value) }; RawNode(ext = data) }',
    'fun encode() = JsonObject(buildMap { put("handle", JsonString(id)) })',
    'fun encode() { val m = mutableMapOf<String, JsonValue>(); m["type"] = value; return JsonObject(m) }',
    'val node = RawNode(ext = mapOf("gesture" to value))',
    ...["mapOf", "linkedMapOf", "mutableMapOf"].map(
      (name) =>
        `val obj = JsonObject(${name}("displayId" to JsonNumber.of(id), "touchable" to JsonBool(true)))`,
    ),
  ])
    expect(checkSerialization(kotlin, "Snapshot.kt", code), code).not.toHaveLength(0);
});

it("allows dynamic JSON, user metadata, regular dictionaries, comparisons and comments", () => {
  const s = `func encode(_ key: String) -> JsonValue {
    var fields: [String: JsonValue] = [:]
    fields[key] = .null
    let flag = fields["mode"] == nil
    // return .object(["id": .int(7)])
    let options = ["displayId": 1]
    return .object(fields)
  }`;
  const k = `fun encode(key: String): JsonObject {
    val fields = mutableMapOf<String, JsonValue>()
    fields[key] = JsonNull
    val flag = fields["mode"] == null
    val options = mapOf("displayId" to 1)
    return JsonObject(fields)
  }`;
  expect(checkSerialization(swift, "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift", s)).toEqual(
    [],
  );
  expect(checkSerialization(swift, "sdk/ios/Sources/Other/EvalEncoder.swift", s)).not.toHaveLength(
    0,
  );
  expect(
    checkSerialization(
      kotlin,
      "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalEncoder.kt",
      k,
    ),
  ).toEqual([]);
  expect(checkSerialization(kotlin, "JsonCodec.kt", k)).not.toHaveLength(0);
  expect(
    checkSerialization(
      swift,
      "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift",
      'let data = JsonValue.object(["handle": .string(id)])',
    ),
  ).not.toHaveLength(0);
  for (const code of [
    'func encode() -> JsonValue { var fields: [String: JsonValue] = [:]; fields["handle"] = .string(id); return .object(fields) }',
    'func encode() -> JsonValue { var fields: [String: JsonValue] = [:]; fields.updateValue(.string(id), forKey: "handle"); return .object(fields) }',
    'func encode() -> JsonValue { let fields: [String: JsonValue] = ["handle": .string(id)]; return .object(fields) }',
  ])
    expect(
      checkSerialization(swift, "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift", code),
      code,
    ).not.toHaveLength(0);
  for (const code of [
    'fun encode(): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields["handle"] = JsonString(id); return JsonObject(fields) }',
    'fun encode(): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields.put("handle", JsonString(id)); return JsonObject(fields) }',
    'fun encode(): JsonObject { val fields: Map<String, JsonValue> = mapOf("handle" to JsonString(id)); return JsonObject(fields) }',
  ])
    expect(
      checkSerialization(
        kotlin,
        "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalEncoder.kt",
        code,
      ),
      code,
    ).not.toHaveLength(0);
  expect(
    checkSerialization(
      kotlin,
      "View.kt",
      "val node = RawNode(touch = geometry).withHostMetadata(builder)",
    ),
  ).toEqual([]);
});

it("protects typed Flutter data while allowing reads from the channel", () => {
  const check = (source: string) => checkSerialization(dart, "snapshot.dart", source);
  expect(check("void capture() { node['touch'] = {'blockerIds': ids}; }")).toHaveLength(2);
  expect(
    check(
      "void capture() { final id = args['id']; node.touch = wire.TouchGeometry(blockerIds: ids); }",
    ),
  ).toEqual([]);
});

const core = "sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core";
const swiftCore = "sdk/ios/Sources/MobileUseCore";

it("rejects the previous Compose provider and indirect extension writes", () => {
  const previous = `fun collect() {
    val ext = buildMap<String, JsonObject> {
      if (path != null) put("hitPath", path.toJson())
      if (clipped != null) put("touch", TouchGeometry(clip = clipped).toJson())
    }
    RawNode(ext = ext.takeIf { it.isNotEmpty() })
  }`;
  for (const code of [
    previous,
    'fun build() { val m = buildMap { put("touch", value) }; node.copy(ext = m.takeIf { it.isNotEmpty() }) }',
    'fun build() { builder.ext += "touch" to value }',
    'fun build() { builder.ext.put("gesture", value) }',
    "fun build() { val alias = builder.ext; alias.putAll(fields) }",
    "fun build() { val fields = mutableMapOf<String, Any>(); fields.putAll(source); JsonObject(fields.toMap()) }",
    'fun build() = node.ext?.get("clipRect")',
    "import io.github.mimichunterz.mobileuse.protocol.JsonObject as ObjectBuilder",
    'fun write() { writer.byte(0x7B); writer.string("id"); writer.byte(0x3A) }',
    `val node = RawNode(${Array(extIndex).fill("x").join(", ")}, extMap)`,
    `val node = RawNode(id = 1, ${Array(extIndex - 1)
      .fill("x")
      .join(", ")}, extMap)`,
    `val updated = node.copy(id = 1, ${Array(extIndex - 1)
      .fill("x")
      .join(", ")}, extMap)`,
  ])
    expect(checkSerialization(kotlin, "ComposeProvider.kt", code), code).not.toHaveLength(0);
  for (const code of [
    'func build() { node.ext = ["touch": value] }',
    'func build() { builder.ext.updateValue(value, forKey: "touch") }',
    "func build() { let data = node.ext }",
    "func build() { let data = try JSONSerialization.data(withJSONObject: fields) }",
    'func build() { writer.raw("{"); writer.string("id"); writer.raw(":1}") }',
  ])
    expect(checkSerialization(swift, "UIKitSnapshot.swift", code), code).not.toHaveLength(0);
  expect(
    checkSerialization(swift, `${swiftCore}/NodeSpi.swift`, "func set() { node.ext = fields }"),
  ).not.toHaveLength(0);
  expect(
    checkSerialization(kotlin, `${core}/NodeSpi.kt`, "fun edit() { builder.ext.put(key, value) }"),
  ).not.toHaveLength(0);
});

it("keeps RPC envelopes and manual encoding out of transport and capture code", () => {
  for (const code of [
    'let event = RpcEvent(method: ProtocolMethods.pong, params: ["ts": .int(ts)])',
    "let event: RpcEvent = .init(method: method, params: fields)",
    'let ts = event.params?["ts"]',
    "let data = try JSONEncoder().encode(fields)",
    "let result = RpcSuccessResponse(id: id, result: value)",
    "let error = RpcError(code: code, message: text, data: fields)",
  ])
    expect(
      checkSerialization(swift, `${swiftCore}/SimulatorSession.swift`, code),
      code,
    ).not.toHaveLength(0);
  for (const code of [
    'val event = RpcEvent(method = ProtocolMethods.PONG, params = mapOf("ts" to ts))',
    "val event = RpcEvent(method, fields)",
    "val event = message.copy(params = fields)",
    'val ts = event.params?.get("ts")',
    "val data = JsonCodec.stringify(message)",
  ])
    expect(
      checkSerialization(kotlin, `${core}/LocalSocketTransport.kt`, code),
      code,
    ).not.toHaveLength(0);
  expect(checkSerialization(kotlin, "Provider.kt", "fun handleStream() = data")).not.toHaveLength(
    0,
  );
  expect(
    checkSerialization(swift, "Model.swift", "struct Payload: Decodable { let nodes: [RawNode] }"),
  ).not.toHaveLength(0);
  for (const code of [
    "func read(_ data: Data) throws { _ = try RpcFrame.decode(data) }",
    "func send(_ tree: UiGetTreeResult) throws { _ = try RpcFrame(id: id, tree: tree, capacity: 64) }",
  ])
    expect(checkSerialization(swift, "UIKitSnapshot.swift", code), code).not.toHaveLength(0);
  expect(
    checkSerialization(
      swift,
      `${swiftCore}/NodeRegistry.swift`,
      'func encode() -> JsonValue { .object(["id": .int(1)]) }',
    ),
  ).not.toHaveLength(0);
  expect(
    checkSerialization(
      swift,
      `${swiftCore}/NodeRegistry.swift`,
      "let k = VirtualKey(local: .object(ObjectIdentifier(child)))",
    ),
  ).toEqual([]);
  expect(
    checkSerialization(kotlin, `${core}/RpcRouter.kt`, "val data = value.toJson()"),
  ).not.toHaveLength(0);
  expect(
    checkSerialization(kotlin, `${core}/Module.kt`, "val data = value.toJson()"),
  ).not.toHaveLength(0);
});

it("rejects direct Dart encoders, raw maps on generated nodes and untyped channel callbacks", () => {
  for (const code of [
    "void build() { node['ext'] = {}; }",
    "void build() { node.json['ext'] = {'badgeType': 'a'}; }",
    "void build() { node.json..['touch'] = 'invalid'; }",
    "void build() { fields.putIfAbsent('touch', () => {}); }",
    "void build() { fields..putIfAbsent('touch', () => {}); }",
    "void build() { fields.update('touch', (_) => {}); }",
    "void build() { fields.addAll({'blockerIds': ids}); }",
    "void build() { fields.addEntries([MapEntry('touch', {})]); }",
    "String encode() => jsonEncode(data);",
    "Map<String, Object> collect() => {'files': files, 'sites': sites, 'byNode': ids};",
    "String encode() => '{\"nodes\":[]}';",
    "void install() { channel.setMethodCallHandler(handler); }",
  ])
    expect(checkSerialization(dart, "snapshot.dart", code), code).not.toHaveLength(0);
  expect(
    checkSerialization(
      dart,
      "other.dart",
      "void build() { final stats = {'id': 1}; stats['visits'] = 2; }",
    ),
  ).toEqual([]);
});
