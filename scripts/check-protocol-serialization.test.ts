import { afterAll, expect, it } from "vitest";
import { checkNonAstSource, checkSerialization } from "./check-protocol-serialization.ts";
import { createParser } from "./native-parser.ts";

const swift = await createParser("swift");
afterAll(() => {
  swift.delete();
});

const swiftCore = "sdk/ios/Sources/MobileUseCore";
const swiftProtocol = "sdk/ios/Sources/MobileUseProtocol";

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

it("blocks Swift JSONDecoder/Decodable outside codecs", () => {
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

it("allows dynamic JSON in EvalEncoder, user metadata, regular dictionaries, and comments", () => {
  const s = `func encode(_ key: String) -> JsonValue {
    var fields: [String: JsonValue] = [:]
    fields[key] = .null
    let flag = fields["mode"] == nil
    // return .object(["id": .int(7)])
    return .object(fields)
  }`;
  expect(checkSerialization(swift, "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift", s)).toEqual(
    [],
  );
  expect(checkSerialization(swift, "sdk/ios/Sources/Other/EvalEncoder.swift", s)).not.toHaveLength(
    0,
  );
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
  expect(
    checkSerialization(
      swift,
      "sdk/ios/Sources/MobileUseCore/EvalEncoder.swift",
      'func update() { lookup("k").count = 1 }',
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
      swift,
      `${swiftCore}/NodeSpi.swift`,
      "struct Builder { var ext: [String: JsonValue] = [:]; func apply(_ target: inout RawNode) { if !ext.isEmpty { target.ext = ext } } }",
    ),
  ).toEqual([]);
});

it("rejects indirect Swift extension writes and codec leakage", () => {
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
  const codecFile = `${swiftProtocol}/JsonValue.swift`;
  for (const typeName of ["FlutterSnapshot", "FlutterSnapshotNode", "FlutterSnapshotPayload"]) {
    expect(
      checkSerialization(swift, codecFile, `func bad(_ x: ${typeName}) {}`),
      `${codecFile}:${typeName}`,
    ).not.toHaveLength(0);
  }
  expect(
    checkSerialization(swift, codecFile, "func leak() { _ = URLSession.shared }"),
  ).not.toHaveLength(0);
});

it("keeps Swift RPC envelopes, EvalValue construction, and manual encoding out of transport and capture code", () => {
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
});

it("enforces physical transport and channel exit allowlists on iOS", () => {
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

it("scans ObjC/C files lexically without false positives on comments, URLs, or FlutterPlatformView types", () => {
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
    ["Bridge.c", "void leak(int fd, const void *b) { send(fd, b, 4, 0); }"],
  ] as const) {
    expect(checkNonAstSource(file, code), `${file}: ${code}`).not.toHaveLength(0);
  }
});
