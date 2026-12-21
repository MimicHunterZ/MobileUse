import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findWireFormatViolationsInSource, sdkSourceFiles } from "./check-wire-format.ts";
import type { TypeDef } from "./ir.ts";
import { buildStreamContext } from "./stream.ts";
import { GENERATED_PROTOCOL_FILES } from "./targets.ts";

describe("findWireFormatViolationsInSource", () => {
  const fields = new Set(["id", "className", "x", "y"]);

  it("detects hand-written JSON keys in Swift raw, normal, and triple-quoted strings", () => {
    const src = [
      'let a = #"{"id":"#',
      'let b = "{\\"className\\":1}"',
      'let c = """',
      '{"x":1}',
      '"""',
    ].join("\n");
    const violations = findWireFormatViolationsInSource("Foo.swift", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "id", line: 1 },
      { field: "className", line: 2 },
      { field: "x", line: 3 },
    ]);
  });

  it("ignores Swift dictionary literals and handles nested interpolation quotes", () => {
    const src = [
      'let dict = ["x": 1, "y": 2]',
      'let msg = "err: \\(dict["id"] ?? "none")"',
      'let ok = "plain text"',
      'let bad = "{\\"id\\":1}"',
    ].join("\n");
    const violations = findWireFormatViolationsInSource("Foo.swift", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "id", line: 4 },
    ]);
  });

  it("handles Kotlin string interpolation, char literals, and trailing quotes in raw strings", () => {
    const src = [
      "val quote = '\"'",
      `val interp = "val=\${map["id"]}"`,
      'val raw = """hello""""',
      'val bad = "{\\"className\\":\\"A\\"}"',
    ].join("\n");
    const violations = findWireFormatViolationsInSource("Foo.kt", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "className", line: 4 },
    ]);
  });

  it("handles nested block comments in Swift and Kotlin without losing sync", () => {
    const src = [
      "/* outer /* inner */",
      'still comment {"id":1}',
      "*/",
      'val real = "{\\"y\\":2}"',
    ].join("\n");
    const violations = findWireFormatViolationsInSource("Foo.kt", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "y", line: 4 },
    ]);
  });

  it("handles Swift triple-quoted escapes and raw-string extended escapes", () => {
    const src = [
      'let a = """',
      "escaped backslash-paren \\\\(",
      'escaped triple \\"""',
      '{\\"id\\":1}',
      '"""',
      'let b = #"foo \\#" bar"#',
      'let c = #"{"className":1}"#',
    ].join("\n");
    const violations = findWireFormatViolationsInSource("Foo.swift", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "id", line: 1 },
      { field: "className", line: 7 },
    ]);
  });

  it("tracks line numbers across ObjC backslash line continuations", () => {
    const src = ['NSString *a = @"hello \\', 'world";', 'NSString *b = @"{\\"id\\":1}";'].join(
      "\n",
    );
    const violations = findWireFormatViolationsInSource("Foo.m", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "id", line: 3 },
    ]);
  });

  it("detects hand-written JSON keys in Dart single, double, triple, and raw strings", () => {
    const src = [
      "const a = '{\"id\":1}';",
      'const b = "{\\"className\\":\\"A\\"}";',
      "const c = '''",
      '{"x":1}',
      "''';",
      'const d = r"""{"y":2}""";',
      "// {'id':1} and {\"id\":1} in comment",
      `const ok = "value=\${map['id']}";`,
    ].join("\n");
    const violations = findWireFormatViolationsInSource("mobileuse_flutter.dart", src, fields);
    expect(violations.map((v) => ({ field: v.field, line: v.line }))).toEqual([
      { field: "id", line: 1 },
      { field: "className", line: 2 },
      { field: "x", line: 3 },
      { field: "y", line: 6 },
    ]);
  });

  it("includes Flutter native bridge and Dart sources and catches hand-written JSON in them", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const files = new Set(
      sdkSourceFiles(repoRoot, GENERATED_PROTOCOL_FILES).map((file) => relative(repoRoot, file)),
    );
    const flutterSwift =
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/MobileUsePlugin.swift";
    const flutterObjc =
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/MobileUseFlutterObjC.m";
    const flutterKotlin =
      "sdk/flutter/mobileuse_flutter/android/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUsePlugin.kt";
    const flutterDart = "sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart";
    expect(files.has(flutterSwift)).toBe(true);
    expect(files.has(flutterObjc)).toBe(true);
    expect(files.has(flutterKotlin)).toBe(true);
    expect(files.has(flutterDart)).toBe(true);
    expect(files.has("sdk/flutter/mobileuse_flutter/lib/src/generated_protocol.dart")).toBe(false);
    expect(files.has("sdk/ios/Sources/MobileUseTransport/JsonValue.swift")).toBe(true);
    expect(
      files.has(
        "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/JsonCodec.kt",
      ),
    ).toBe(true);
    expect(files.has("sdk/ios/Sources/MobileUseProtocol/GeneratedProtocol.swift")).toBe(false);
    expect(files.has("sdk/ios/Sources/MobileUseTransport/GeneratedTransport.swift")).toBe(false);
    expect(
      files.has(
        "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/GeneratedFlutterBridge.swift",
      ),
    ).toBe(false);
    expect(
      files.has(
        "sdk/android/mobileuse-protocol/src/main/kotlin/io/github/mimichunterz/mobileuse/protocol/GeneratedProtocol.kt",
      ),
    ).toBe(false);
    expect(
      files.has(
        "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/GeneratedTransport.kt",
      ),
    ).toBe(false);
    expect(
      files.has(
        "sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/GeneratedFlutterBridge.kt",
      ),
    ).toBe(false);

    expect(
      findWireFormatViolationsInSource(flutterSwift, 'let raw = #"{"id":1}"#', fields).map(
        (v) => v.field,
      ),
    ).toEqual(["id"]);
    expect(
      findWireFormatViolationsInSource(
        flutterKotlin,
        'val raw = """{"className":"A"}"""',
        fields,
      ).map((v) => v.field),
    ).toEqual(["className"]);
    expect(
      findWireFormatViolationsInSource(flutterDart, "const raw = '{\"id\":1}';", fields).map(
        (v) => v.field,
      ),
    ).toEqual(["id"]);
    expect(
      findWireFormatViolationsInSource(
        "sdk/ios/Sources/MobileUseRuntime/Native.c",
        'const char *raw = "{\\"id\\":1}";',
        fields,
      ).map((v) => v.field),
    ).toEqual(["id"]);
    expect(
      findWireFormatViolationsInSource(
        "sdk/ios/Sources/MobileUseRuntime/Native.cpp",
        'const char *raw = "{\\"className\\":\\"A\\"}";',
        fields,
      ).map((v) => v.field),
    ).toEqual(["className"]);
  });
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
