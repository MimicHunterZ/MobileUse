import { afterAll, expect, it } from "vitest";
import { checkSerialization } from "./check-protocol-serialization.ts";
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
  expect(checkSerialization(swift, "JsonValue.swift", s)).toEqual([]);
  expect(checkSerialization(kotlin, "JsonCodec.kt", k)).toEqual([]);
  expect(checkSerialization(kotlin, "View.kt", "val node = RawNode(ext = builder.ext)")).toEqual(
    [],
  );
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
