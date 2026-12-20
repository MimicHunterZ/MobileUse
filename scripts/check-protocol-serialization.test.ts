import { afterAll, expect, it } from "vitest";
import {
  checkNonAstSource,
  checkSerialization,
  rawNodeExtIndex,
} from "./check-protocol-serialization.ts";
import { createParser } from "./native-parser.ts";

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
    "struct Out: Encodable { let id: Int }",
    "struct Both: Codable { let id: Int }",
    "func encode(_ x: RawNode) throws { _ = try JSONEncoder().encode(x) }",
  ])
    expect(checkSerialization(swift, "Snapshot.swift", code), code).not.toHaveLength(0);
});

it("rejects Kotlin serializers, built-in writers, map factories and indexed writes", () => {
  for (const code of [
    "fun EvalHandle.toJson() = JsonNull",
    'fun make() { val data = buildMap { put("touch", value) }; RawNode(ext = data) }',
    'fun encode() = JsonObject(buildMap { put("handle", JsonString(id)) })',
    'fun encode() { val m = mutableMapOf<String, JsonValue>(); m["type"] = value; return JsonObject(m) }',
    'val node = RawNode(ext = mapOf("gesture" to value))',
    "fun write(w: android.util.JsonWriter) { w.beginObject() }",
    'fun write() = org.json.JSONStringer().`object`().key("id").value(1).endObject().toString()',
    "fun parse(s: String) = org.json.JSONTokener(s).nextValue()",
    ...["mapOf", "linkedMapOf", "mutableMapOf"].map(
      (name) =>
        `val obj = JsonObject(${name}("displayId" to JsonNumber.of(id), "touchable" to JsonBool(true)))`,
    ),
  ])
    expect(checkSerialization(kotlin, "Snapshot.kt", code), code).not.toHaveLength(0);
});

it("allows Android JsonReader while blocking Swift JSONDecoder/Decodable and all writers", () => {
  expect(
    checkSerialization(
      kotlin,
      "ExternalData.kt",
      "fun parse(reader: android.util.JsonReader): String { reader.beginObject(); return reader.nextName() }",
    ),
  ).toEqual([]);
  for (const [file, code] of [
    [
      `${swiftCore}/SimulatorSession.swift`,
      "func forge(_ data: Data) throws -> RpcEvent { try JSONDecoder().decode(RpcEvent.self, from: data) }",
    ],
    [
      `${swiftCore}/SimulatorSession.swift`,
      "func forge(_ data: Data) throws -> RpcSuccessResponse { try JSONDecoder().decode(RpcSuccessResponse.self, from: data) }",
    ],
    [
      "UIKitSnapshot.swift",
      "func forge(_ data: Data) throws -> RawNode { try JSONDecoder().decode(RawNode.self, from: data) }",
    ],
    [
      "UIKitSnapshot.swift",
      "struct Wrap: Decodable { let node: RawNode }\nfunc forge(_ data: Data) throws -> RawNode { try JSONDecoder().decode(Wrap.self, from: data).node }",
    ],
  ] as const) {
    expect(checkSerialization(swift, file, code), `${file}: ${code}`).not.toHaveLength(0);
  }
});

it("allows dynamic JSON, user metadata, regular dictionaries, comparisons and comments", () => {
  const s = `func encode(_ key: String) -> JsonValue {
    var fields: [String: JsonValue] = [:]
    fields[key] = .null
    let flag = fields["mode"] == nil
    // return .object(["id": .int(7)])
    return .object(fields)
  }`;
  const k = `fun encode(key: String): JsonObject {
    val fields = mutableMapOf<String, JsonValue>()
    fields[key] = JsonNull
    val flag = fields["mode"] == null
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
  for (const code of [
    'let data = JsonValue.object(["handle": .string(id)])',
    'let data = MobileUseProtocol.JsonValue.object(["handle": .string(id)])',
    'func encode() -> JsonValue { var fields: [String: JsonValue] = [:]; fields["handle"] = .string(id); return .object(fields) }',
    'func encode() -> JsonValue { var fields: [String: JsonValue] = [:]; fields.updateValue(.string(id), forKey: "handle"); return .object(fields) }',
    'func encode() -> JsonValue { let fields: [String: JsonValue] = ["handle": .string(id)]; return .object(fields) }',
    'func encode() -> JsonValue { let fields = ["handle": JsonValue.string(id)]; return .object(fields) }',
    'func encode(_ v: JsonValue) -> JsonValue { let fields: [String: JsonValue] = ["handle": v]; return .object(fields) }',
    'func make(_ v: JsonValue) -> [String: JsonValue] { ["handle": v] }',
    'func merge(_ v: JsonValue) { var fields: [String: JsonValue] = [:]; fields.merge(["handle": v]) { _, b in b } }',
  ])
    expect(
      checkSerialization(swift, "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift", code),
      code,
    ).not.toHaveLength(0);
  for (const code of [
    'fun encode() = io.github.mimichunterz.mobileuse.protocol.JsonObject(mapOf("handle" to JsonString(id)))',
    'fun encode(): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields["handle"] = JsonString(id); return JsonObject(fields) }',
    'fun encode(): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields.put("handle", JsonString(id)); return JsonObject(fields) }',
    'fun encode(v: JsonValue): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields.put(key = "handle", value = v); return JsonObject(fields) }',
    'fun encode(v: JsonValue): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields.put(value = v, key = "handle"); return JsonObject(fields) }',
    'fun encode(): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields.putIfAbsent("handle", JsonString(id)); return JsonObject(fields) }',
    'fun encode(v: JsonValue): JsonObject { val fields = mutableMapOf<String, JsonValue>(); fields += "handle" to v; return JsonObject(fields) }',
    'fun encode(v: JsonValue): JsonObject { val fields: Map<String, JsonValue> = mapOf("handle" to v); return JsonObject(fields) }',
    'fun encode(): JsonObject { val fields = mapOf("handle" to JsonString(id)); return JsonObject(fields) }',
    'fun make(v: JsonValue) = mapOf("handle" to v)',
    'fun fill(fields: MutableMap<String, JsonValue>, v: JsonValue) { fields.putAll(mapOf("handle" to v)) }',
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
      swift,
      "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift",
      'func update() { lookup("k").count = 1 }',
    ),
  ).toEqual([]);
  expect(
    checkSerialization(
      kotlin,
      "View.kt",
      'val node = RawNode(touch = geometry).withHostMetadata(builder)\nval options = mapOf("displayId" to 1)\nval x = cfg.params\nval b = buf.byte(0)\nval r = reader.raw(4)\nval ok = configure(params = p)',
    ),
  ).toEqual([]);
  expect(
    checkSerialization(
      swift,
      "UIKitSnapshot.swift",
      `func make() -> RawNode { .init(id: 1, className: "UILabel", simpleName: "UILabel", value: "abc") }
      func box() -> Box { .init(value: 42, data: d) }
      let options = ["displayId": 1]
      let local: VirtualLocalKey = .object(id)
      let p = cfg.params`,
    ),
  ).toEqual([]);
  expect(
    checkSerialization(
      swift,
      `${swiftCore}/SimulatorSession.swift`,
      `let list: [RpcEvent] = .init()
      func make() -> EvalValue {
        let r: () -> Rect = { return .init(x: 0, y: 0, width: 1, height: 1) }
        _ = r()
        return enc.encodeValue(1)
      }`,
    ),
  ).toEqual([]);
  expect(
    checkSerialization(
      kotlin,
      `${core}/NodeSpi.kt`,
      "fun apply(metadata: NodeMetadataBuilder) { if (!metadata.ext.isEmpty()) node.copy(ext = metadata.ext) }",
    ),
  ).toEqual([]);
  expect(
    checkSerialization(
      swift,
      `${swiftCore}/NodeSpi.swift`,
      "struct Builder { var ext: [String: JsonValue] = [:]; func apply(_ target: inout RawNode) { if !ext.isEmpty { target.ext = ext } } }",
    ),
  ).toEqual([]);
});

const core = "sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core";
const protocolKt =
  "sdk/android/mobileuse-protocol/src/main/kotlin/io/github/mimichunterz/mobileuse/protocol";
const swiftCore = "sdk/ios/Sources/MobileUseCore";
const swiftProtocol = "sdk/ios/Sources/MobileUseProtocol";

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
    'fun write() { val writer = JsonStreamWriter(); writer.byte(0x7B); writer.string("id"); writer.byte(0x3A) }',
    `val node = RawNode(${Array(rawNodeExtIndex).fill("x").join(", ")}, extMap)`,
    `val node = RawNode(id = 1, ${Array(rawNodeExtIndex - 1)
      .fill("x")
      .join(", ")}, extMap)`,
    `val updated = node.copy(id = 1, ${Array(rawNodeExtIndex - 1)
      .fill("x")
      .join(", ")}, extMap)`,
  ])
    expect(checkSerialization(kotlin, "ComposeProvider.kt", code), code).not.toHaveLength(0);
  for (const code of [
    'func build() { node.ext = ["touch": value] }',
    'func build() { builder.ext.updateValue(value, forKey: "touch") }',
    "func build() { let data = node.ext }",
    "func build() { let data = try JSONSerialization.data(withJSONObject: fields) }",
    'func build() { var writer = JsonStreamWriter(); writer.raw("{"); writer.string("id"); writer.raw(":1}") }',
  ])
    expect(checkSerialization(swift, "UIKitSnapshot.swift", code), code).not.toHaveLength(0);
  expect(
    checkSerialization(swift, `${swiftCore}/NodeSpi.swift`, "func set() { node.ext = fields }"),
  ).not.toHaveLength(0);
  expect(
    checkSerialization(kotlin, `${core}/NodeSpi.kt`, "fun edit() { builder.ext.put(key, value) }"),
  ).not.toHaveLength(0);
  for (const codecFile of [`${protocolKt}/JsonCodec.kt`, `${swiftProtocol}/JsonValue.swift`]) {
    const parser = codecFile.endsWith(".swift") ? swift : kotlin;
    for (const typeName of ["FlutterSnapshot", "FlutterSnapshotNode", "FlutterSnapshotPayload"]) {
      const code = codecFile.endsWith(".swift")
        ? `func bad(_ x: ${typeName}) {}`
        : `fun bad(x: ${typeName}) {}`;
      expect(
        checkSerialization(parser, codecFile, code),
        `${codecFile}:${typeName}`,
      ).not.toHaveLength(0);
    }
    const leak = codecFile.endsWith(".swift")
      ? "func leak() { _ = URLSession.shared }"
      : 'fun leak() { val s = Socket("127.0.0.1", 80) }';
    expect(checkSerialization(parser, codecFile, leak), `${codecFile}:${leak}`).not.toHaveLength(0);
  }
});

it("keeps RPC envelopes, EvalValue construction, and manual encoding out of transport and capture code", () => {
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
  for (const code of [
    "func read(_ data: Data) throws { _ = try RpcFrame.decode(data) }",
    "func send(_ tree: UiGetTreeResult) throws { _ = try RpcFrame(id: id, tree: tree, capacity: 64) }",
    "func wrap(_ v: Any) { _ = EvalValue(value: v) }",
  ])
    expect(checkSerialization(swift, "UIKitSnapshot.swift", code), code).not.toHaveLength(0);
  for (const code of [
    "func wrap() throws { _ = try EvalValue(value: x).encodedBytes(capacity: 64) }",
    "func wrap() -> EvalValue { .init(value: x) }",
    "func wrap() -> EvalValue? { .init(value: x) }",
    "let v: MobileUseProtocol.EvalValue = .init(value: x)",
  ])
    expect(
      checkSerialization(swift, `${swiftCore}/MobileUseEvalBridge.swift`, code),
      code,
    ).not.toHaveLength(0);
  expect(
    checkSerialization(
      kotlin,
      "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalModule.kt",
      "fun wrap() = EvalValue(x)",
    ),
  ).not.toHaveLength(0);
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
  for (const file of [`${core}/RpcRouter.kt`, `${core}/Module.kt`]) {
    expect(checkSerialization(kotlin, file, "val data = value.toJson()")).not.toHaveLength(0);
    expect(checkSerialization(kotlin, file, "val x: JsonValue = v")).not.toHaveLength(0);
    expect(checkSerialization(kotlin, file, "val p = request.params")).not.toHaveLength(0);
  }
});

it("enforces physical transport and channel exit allowlists across Android and iOS", () => {
  for (const code of [
    "fun leak() { val s = LocalSocket() }",
    'fun leak() { val s = LocalServerSocket("x") }',
    'fun leak(m: BinaryMessenger) { MethodChannel(m, "c") }',
    'fun leak(m: BinaryMessenger) { BasicMessageChannel(m, "c", codec) }',
    'fun leak(m: BinaryMessenger) { EventChannel(m, "c") }',
    'fun leak() { val s = Socket("127.0.0.1", 8080) }',
    "fun leak() { val s = ServerSocket(8080) }",
    "fun leak() { val s = DatagramSocket() }",
    "fun leak() { val s = SocketChannel.open() }",
    "fun leak() { val s = ServerSocketChannel.open() }",
    "fun leak(u: java.net.URL) { val c = u.openConnection() as HttpURLConnection }",
  ])
    expect(checkSerialization(kotlin, "Capture.kt", code), code).not.toHaveLength(0);

  for (const code of [
    "func leak(_ c: NWConnection) {}",
    "func leak(_ l: NWListener) {}",
    "func leak(_ c: FlutterMethodChannel) {}",
    "func leak(_ c: FlutterBasicMessageChannel) {}",
    "func leak(_ c: FlutterEventChannel) {}",
    "func leak(_ m: FlutterBinaryMessenger) {}",
    "func leak(_ s: CFSocket) {}",
    "func leak(_ s: CFStream) {}",
    "func leak() { _ = URLSession.shared }",
    "func leak() { _ = NSURLSession.shared }",
    "func leak() { _ = socket(AF_INET, SOCK_STREAM, 0) }",
    "func leak(_ fd: Int32, _ buf: UnsafeRawPointer) { _ = send(fd, buf, 4, 0) }",
    "func leak(_ fd: Int32, _ buf: UnsafeRawPointer) { _ = Darwin.send(fd, buf, 4, 0) }",
  ])
    expect(checkSerialization(swift, "Capture.swift", code), code).not.toHaveLength(0);
});

it("blocks Dart serialization and platform-channel exits while allowing ordinary maps and toJsonMap", () => {
  for (const code of [
    "import 'dart:convert';",
    "import 'dart:io';",
    "import 'dart:ffi';",
    "import '''dart:convert''';",
    "String encode() => jsonEncode(data);",
    "Object decode(String s) => jsonDecode(s);",
    "final e = JsonUtf8Encoder();",
    "final c = JsonCodec();",
    "Map<String, Object?> toJson() => {};",
    "final ch = MethodChannel('c');",
    "final ch = OptionalMethodChannel('c');",
    "final ch = BasicMessageChannel<String>('c', StringCodec());",
    "final ch = EventChannel('c');",
    "void bind(BinaryMessenger m) { m.setMessageHandler('c', (_) async => null); }",
    "void bg() { BackgroundIsolateBinaryMessenger.ensureInitialized(token); }",
    "void hook() { PlatformDispatcher.instance.onPlatformMessage = null; }",
    "void bind() { ServicesBinding.instance.defaultBinaryMessenger.send('c', null); }",
    "void install() { channel.setMethodCallHandler(handler); }",
    "Future<void> ping() => channel.invokeMethod('ready');",
    "Future<void> ping() => channel.invokeMapMethod('ready');",
    "Future<void> ping() => channel.invokeListMethod('ready');",
    "void raw() { ui.channelBuffers.push('c', null, (_) {}); }",
    "void ext() { registerExtension('ext.mobileuse', (_, __) async => null); }",
    "void evt() { postEvent('mobileuse', {}); }",
    "Future<void> net() async { await Socket.connect('127.0.0.1', 8080); }",
    "final client = HttpClient();",
    "Future<void> ws() async { await WebSocket.connect('ws://127.0.0.1'); }",
    "const codec = JSONMessageCodec();",
    "const codec = JSONMethodCodec();",
    "const codec = StandardMethodCodec();",
    "String encode() => '{\"nodes\":[]}';",
  ])
    expect(checkSerialization(dart, "snapshot.dart", code), code).not.toHaveLength(0);

  for (const code of [
    "void build() { final stats = {'id': 1, 'local': true}; stats['visits'] = 2; }",
    "class _BatchNode { @override Map<String, Object?> toJsonMap(Object delegate) => super.toJsonMap(delegate); }",
  ])
    expect(checkSerialization(dart, "widget_sources.dart", code), code).toEqual([]);
});

it("scans ObjC/Java files lexically without false positives on comments, URLs, or FlutterPlatformView types", () => {
  expect(
    checkNonAstSource(
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/MobileUseFlutterObjC.m",
      `// NSJSONSerialization and ext in comment
      /* URLSession in block comment */
      static NSString *url = @"https://example.com/ext";
      typedef void (*DisposeIMP)(id, SEL, FlutterMethodCall *, FlutterResult);
      - (NSObject<FlutterMessageCodec> *)createArgsCodec { return nil; }`,
    ),
  ).toEqual([]);

  for (const [file, code] of [
    [
      "Bridge.m",
      "void leak(void) { [NSJSONSerialization dataWithJSONObject:nil options:0 error:nil]; }",
    ],
    ["Bridge.m", "void leak(int fd, const void *b) { send(fd, b, 4, 0); }"],
    ["Bridge.m", "void leak(FlutterMethodChannel *c) { (void)c; }"],
    ["Helper.java", "class Helper { void leak(android.util.JsonWriter w) { w.beginObject(); } }"],
    ["Helper.java", "class Helper { void leak() { new java.net.Socket(); } }"],
    [
      "Helper.java",
      'class Helper { String note = """\nhello "world\n"""; void leak() { new org.json.JSONObject(); } }',
    ],
    ["Bridge.c", "void leak(int fd, const void *b) { send(fd, b, 4, 0); }"],
  ] as const) {
    expect(checkNonAstSource(file, code), `${file}: ${code}`).not.toHaveLength(0);
  }
});
