import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it } from "vitest";
import { formatDartSnippet } from "./dart.ts";
import { parseDartSnippet } from "./dart-parser.ts";

function expectProtocolError(fn: () => unknown, code: string, messageSubstring?: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(RpcProtocolError);
  const err = caught as RpcProtocolError;
  expect(err.code).toBe(code);
  if (messageSubstring) {
    expect(err.message).toContain(messageSubstring);
  }
}

describe("parseDartSnippet and formatDartSnippet", () => {
  it("prepares async expressions and statements with nullable bindings", () => {
    const parsedExpr = parseDartSnippet("1 + 2");
    expect(parsedExpr).toEqual({ folded: "1 + 2", isStatements: false });
    expect(formatDartSnippet(parsedExpr, [])).toBe(
      "(() { final muFn = () async => (1 + 2); return muPin.prepare(muFn); })()",
    );

    const formattedWithOptions = formatDartSnippet(parsedExpr, ["state", "renderObject"]);
    expect(formattedWithOptions).toBe(
      "(() { final dynamic state = null; final dynamic renderObject = null; final muFn = () async => (1 + 2); return muPin.prepare(muFn); })()",
    );

    const parsedStmt = parseDartSnippet("final x = 1;\nreturn x + 1;");
    expect(parsedStmt).toEqual({ folded: "final x = 1; return x + 1;", isStatements: true });
    expect(formatDartSnippet(parsedStmt, [])).toBe(
      "(() { final muFn = () async { final x = 1; return x + 1; }; return muPin.prepare(muFn); })()",
    );
  });

  it("wraps braced statement blocks without changing map or set expressions", () => {
    const parsed = parseDartSnippet("/* block */ { final n = 41; return n + 1; }");
    expect(formatDartSnippet(parsed, [])).toContain("() async { { final n = 41; return n + 1; } }");
    expect(parseDartSnippet("{ print(1); }").isStatements).toBe(true);
    for (const expr of [
      "{}",
      "{1, 2}",
      "{'key': ';'}",
      "{'f': () { return 42; }}",
      "{() { return 1; }}",
    ]) {
      expect(parseDartSnippet(expr).isStatements).toBe(false);
    }
  });

  it("classifies block statement keywords while keeping expressions as expressions", () => {
    for (const stmt of [
      "if (ok) { return 1; }",
      "for (final x in xs) { print(x); }",
      "await for (final x in stream) { return x; }",
      "outer: await for (final x in stream) { if (x < 0) break outer; return x; }",
      "outer: inner: await /* next */ for (final x in stream) { break outer; }",
      "while (flag) { step(); }",
      "try { work(); } catch (e) { return e; }",
    ]) {
      expect(parseDartSnippet(stmt).isStatements).toBe(true);
    }

    for (const expr of [
      "const [1, 2]",
      "throw StateError('boom')",
      "items.map((e) { final v = e + 1; return v; }).toList()",
      "ifValue + 1",
      "await fetchValue()",
      "await formatValue()",
      "(label: await fetchValue())",
    ]) {
      expect(parseDartSnippet(expr).isStatements).toBe(false);
    }
  });
});

describe("Dart switch statement vs switch expression classification", () => {
  it("recognizes switch statements including empty blocks, guards with arrows, and parens in strings", () => {
    const cases = [
      "switch (x) {\n  case 1:\n    return 'a';\n  default:\n    return 'b';\n}",
      "switch (x) { case int n when check((v) => v > 0): return n; default: return 0; }",
      "switch (fn(')')) { case 1: return true; }",
      "switch (x) {}",
    ];
    for (const snippet of cases) {
      const parsed = parseDartSnippet(snippet);
      expect(parsed.isStatements).toBe(true);
      expect(formatDartSnippet(parsed, [])).toContain("final muFn = () async {");
    }
  });

  it("recognizes switch expressions including when guards, nested switch statements, patterns, and keyword-like identifiers", () => {
    const cases = [
      "switch (x) { 1 => 'a', _ => 'b' }",
      "switch (x) { int n when check((v) => v > 0) => n, _ => 0 }",
      "switch (x) { 1 => () { switch (y) { case 0: return 'z'; } }, _ => () => 'w' }",
      "switch (x) { [1, 2] => 'list', _ => 'other' }",
      "switch (x) { caseValue => 1, defaultValue => 2 }",
      "switch (x) { 'case' => 1, 'default' => 2 }",
      "switch (x) {} + 1",
    ];
    for (const snippet of cases) {
      const parsed = parseDartSnippet(snippet);
      expect(parsed.isStatements).toBe(false);
      expect(formatDartSnippet(parsed, [])).toContain("final muFn = () async => (");
    }
  });
});

describe("Dart strings, triple-quoted folding, raw strings, and interpolation", () => {
  it("folds triple-quoted strings, strips immediate leading newline, and escapes embedded quotes", () => {
    expect(parseDartSnippet("'''\nline1\nline2'''").folded).toBe("'line1\\nline2'");
    expect(parseDartSnippet("'''\r\nline1\r\nline2'''").folded).toBe("'line1\\nline2'");
    expect(parseDartSnippet("'''it's fine'''").folded).toBe("'it\\'s fine'");
    expect(parseDartSnippet('"""say "hi" ok"""').folded).toBe('"say \\"hi\\" ok"');
    expect(parseDartSnippet("'''a\\\nb\\\r\nc'''").folded).toBe("'a\\nb\\nc'");
  });

  it("folds raw triple-quoted strings into escaped double-quoted single-line strings", () => {
    const singleRaw = parseDartSnippet("r'''\npath\\to\\$file \"q\"\nline2\r'''");
    expect(singleRaw.folded).toBe('"path\\\\to\\\\\\$file \\"q\\"\\nline2\\r"');
    expect(singleRaw.folded).not.toContain("\n");
    expect(singleRaw.folded).not.toContain("\r");

    const doubleRaw = parseDartSnippet(`r"""\r\n\${notInterp} \\ "quoted"\n"""`);
    expect(doubleRaw.folded).toBe(`"\\\${notInterp} \\\\ \\"quoted\\"\\n"`);

    expect(parseDartSnippet("r'a\\nb$x'").folded).toBe("r'a\\nb$x'");
    expect(parseDartSnippet('r"a\\nb$x"').folded).toBe('r"a\\nb$x"');
    expect(parseDartSnippet("varr + 'ok'").folded).toBe("varr + 'ok'");
  });

  it("handles multiline interpolations, comments inside interpolations, and nested quotes/braces", () => {
    const multilineInterp = parseDartSnippet(
      `'''line1\n\${\n  // inline comment\n  items.map((e) => e['k']).join(',')\n}\nline2'''`,
    );
    expect(multilineInterp.isStatements).toBe(false);
    expect(multilineInterp.folded).not.toContain("\n");
    expect(multilineInterp.folded).not.toContain("inline comment");
    expect(multilineInterp.folded).toContain("items.map((e) => e['k']).join(',')");

    expect(parseDartSnippet(`"\${map['}']}"`).folded).toBe(`"\${map['}']}"`);
    expect(parseDartSnippet(`'\${map["}"]}'`).folded).toBe(`'\${map["}"]}'`);
    expect(parseDartSnippet(`"prefix \${cond ? "\${m['}']}" : 'ok'} suffix"`).folded).toBe(
      `"prefix \${cond ? "\${m['}']}" : 'ok'} suffix"`,
    );
    expect(parseDartSnippet(`"\${(() { final v = 1; return v; })()}"`).isStatements).toBe(false);
    expect(parseDartSnippet(`'sum=\${1 +\n 2}'`).folded).toBe(`'sum=\${1 +  2}'`);
  });
});

describe("Dart comments, top-level import guard, and syntax error handling", () => {
  it("strips line and nested block comments without touching comment tokens inside strings", () => {
    const parsed = parseDartSnippet(`
      // compute sum
      final a = 10; /* outer /* nested */ comment */
      final b = "hello // not /* a */ comment";
      return a + b.length;
    `);
    expect(parsed.isStatements).toBe(true);
    expect(parsed.folded).not.toContain("\n");
    expect(parsed.folded).not.toContain("compute sum");
    expect(parsed.folded).not.toContain("nested");
    expect(parsed.folded).toContain('"hello // not /* a */ comment"');
  });

  it("rejects top-level import statements including comment-wrapped forms while allowing non-import usages", () => {
    for (const bad of [
      "import 'dart:math';\npi",
      '/* leading */\n// comment\nimport "package:demo/repo.dart";\n1',
      "import/*c*/'dart:math';\n1",
      "import//c\n'dart:math';\n1",
      "import'dart:math';",
      "import r'dart:math';",
    ]) {
      expectProtocolError(() => parseDartSnippet(bad), "INVALID_ARGS", "--library");
    }

    expect(() => parseDartSnippet("// import 'dart:math';\n1 + 1")).not.toThrow();
    expect(() => parseDartSnippet("/* import 'dart:math'; */ 42")).not.toThrow();
    expect(() => parseDartSnippet("'import dart:math'")).not.toThrow();
    expect(() => parseDartSnippet("importer + 1")).not.toThrow();
    expect(() => parseDartSnippet("import_id")).not.toThrow();
  });

  it("rejects empty or comment-only inputs with INVALID_ARGS", () => {
    for (const empty of ["", "   \n\t\r  ", "// only line comment", "/* only */ // end"]) {
      expectProtocolError(() => parseDartSnippet(empty), "INVALID_ARGS", "Expected a Dart snippet");
    }
  });

  it("rejects unterminated strings, newlines in single-line strings, unterminated interpolations, and unterminated block comments", () => {
    expectProtocolError(() => parseDartSnippet("'line1\nline2'"), "COMPILE_ERROR", "string");
    expectProtocolError(() => parseDartSnippet("'line1\rline2'"), "COMPILE_ERROR", "string");
    expectProtocolError(() => parseDartSnippet("'line1\\\nline2'"), "COMPILE_ERROR", "string");
    expectProtocolError(() => parseDartSnippet("r'line1\nline2'"), "COMPILE_ERROR", "string");
    expectProtocolError(() => parseDartSnippet('"unterminated'), "COMPILE_ERROR", "string");
    expectProtocolError(() => parseDartSnippet("r'unterminated"), "COMPILE_ERROR", "string");
    expectProtocolError(
      () => parseDartSnippet("'''unterminated"),
      "COMPILE_ERROR",
      "multiline string",
    );
    expectProtocolError(
      () => parseDartSnippet('r"""unterminated'),
      "COMPILE_ERROR",
      "multiline string",
    );
    expectProtocolError(
      () => parseDartSnippet(`"hello \${1 + 2`),
      "COMPILE_ERROR",
      "interpolation",
    );
    expectProtocolError(
      () => parseDartSnippet("/* outer /* inner */ 1"),
      "COMPILE_ERROR",
      "comment",
    );
  });
});
