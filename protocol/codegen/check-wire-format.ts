import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import type { TypeDef } from "./ir.ts";

export interface WireFormatViolation {
  file: string;
  line: number;
  field: string;
  snippet: string;
}

const SOURCE_EXTENSIONS = new Set([
  ".swift",
  ".m",
  ".mm",
  ".h",
  ".c",
  ".cc",
  ".cpp",
  ".cxx",
  ".hpp",
  ".kt",
  ".java",
  ".dart",
]);

export function collectProtocolFieldNames(defs: readonly TypeDef[]): Set<string> {
  const fields = new Set<string>();
  for (const def of defs) {
    if (def.kind === "object") {
      for (const field of def.fields) {
        fields.add(field.name);
      }
    }
  }
  return fields;
}

interface StringToken {
  start: number;
  end: number;
  line: number;
  content: string;
  raw: boolean;
}

interface LexerOptions {
  allowNestedBlockComments: boolean;
  hasSingleQuoteCharLiteral: boolean;
  isDart: boolean;
  swiftInterpolation: boolean;
  kotlinInterpolation: boolean;
  hasTripleQuotedString: boolean;
  tripleQuoteSupportsEscapes: boolean;
}

function optionsForFile(filePath: string): LexerOptions {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".swift") {
    return {
      allowNestedBlockComments: true,
      hasSingleQuoteCharLiteral: false,
      isDart: false,
      swiftInterpolation: true,
      kotlinInterpolation: false,
      hasTripleQuotedString: true,
      tripleQuoteSupportsEscapes: true,
    };
  }
  if (ext === ".kt") {
    return {
      allowNestedBlockComments: true,
      hasSingleQuoteCharLiteral: true,
      isDart: false,
      swiftInterpolation: false,
      kotlinInterpolation: true,
      hasTripleQuotedString: true,
      tripleQuoteSupportsEscapes: false,
    };
  }
  if (ext === ".dart") {
    return {
      allowNestedBlockComments: true,
      hasSingleQuoteCharLiteral: false,
      isDart: true,
      swiftInterpolation: false,
      kotlinInterpolation: true,
      hasTripleQuotedString: true,
      tripleQuoteSupportsEscapes: true,
    };
  }
  return {
    allowNestedBlockComments: false,
    hasSingleQuoteCharLiteral: true,
    isDart: false,
    swiftInterpolation: false,
    kotlinInterpolation: false,
    hasTripleQuotedString: ext === ".java",
    tripleQuoteSupportsEscapes: ext === ".java",
  };
}

class SourceStringLexer {
  private readonly source: string;
  private readonly len: number;
  private readonly opts: LexerOptions;
  private i = 0;
  private line = 1;
  readonly tokens: StringToken[] = [];

  constructor(source: string, opts: LexerOptions) {
    this.source = source;
    this.len = source.length;
    this.opts = opts;
  }

  scanAll(): StringToken[] {
    this.scanUntil(null);
    return this.tokens;
  }

  private scanUntil(stopChar: string | null): void {
    let depth = 0;
    while (this.i < this.len) {
      const ch = this.source[this.i];
      const next = this.source[this.i + 1];

      if (stopChar !== null) {
        if (stopChar === ")" && ch === "(") {
          depth += 1;
          this.i += 1;
          continue;
        }
        if (stopChar === "}" && ch === "{") {
          depth += 1;
          this.i += 1;
          continue;
        }
        if (ch === stopChar) {
          this.i += 1;
          if (depth === 0) return;
          depth -= 1;
          continue;
        }
      }

      if (ch === "\n") {
        this.line += 1;
        this.i += 1;
        continue;
      }

      // Line comment
      if (ch === "/" && next === "/") {
        this.i += 2;
        while (this.i < this.len && this.source[this.i] !== "\n") this.i += 1;
        continue;
      }

      // Block comment (nested for Swift/Kotlin)
      if (ch === "/" && next === "*") {
        this.skipBlockComment();
        continue;
      }

      // Character literal in Kotlin/Java/ObjC
      if (this.opts.hasSingleQuoteCharLiteral && ch === "'") {
        this.skipCharLiteral();
        continue;
      }

      // Dart raw string: r'...', r"...", r'''...''', r"""..."""
      if (this.opts.isDart && ch === "r" && (next === "'" || next === '"')) {
        const prev = this.i > 0 ? this.source[this.i - 1] : "";
        if (!prev || !/[A-Za-z0-9_$]/.test(prev)) {
          this.scanDartRawString(next);
          continue;
        }
      }

      // Swift raw string: #"..."# or #"""..."""#
      if (this.opts.swiftInterpolation && ch === "#") {
        if (this.tryScanSwiftRawString()) continue;
      }

      // Triple-quoted string: """...""" (Swift/Kotlin/Java/Dart) or '''...''' (Dart)
      if (
        this.opts.hasTripleQuotedString &&
        (ch === '"' || (this.opts.isDart && ch === "'")) &&
        next === ch &&
        this.source[this.i + 2] === ch
      ) {
        this.scanTripleQuotedString(ch);
        continue;
      }

      // Standard quoted string: "..." (or '...' in Dart)
      if (ch === '"' || (this.opts.isDart && ch === "'")) {
        this.scanQuotedString(ch);
        continue;
      }

      this.i += 1;
    }
  }

  private skipBlockComment(): void {
    this.i += 2;
    let commentDepth = 1;
    while (this.i < this.len && commentDepth > 0) {
      const ch = this.source[this.i];
      const next = this.source[this.i + 1];
      if (ch === "\n") {
        this.line += 1;
        this.i += 1;
      } else if (this.opts.allowNestedBlockComments && ch === "/" && next === "*") {
        commentDepth += 1;
        this.i += 2;
      } else if (ch === "*" && next === "/") {
        commentDepth -= 1;
        this.i += 2;
      } else {
        this.i += 1;
      }
    }
  }

  private skipCharLiteral(): void {
    this.i += 1;
    while (this.i < this.len) {
      const ch = this.source[this.i];
      if (ch === "\\") {
        if (this.source[this.i + 1] === "\n") this.line += 1;
        this.i += 2;
        continue;
      }
      if (ch === "'") {
        this.i += 1;
        return;
      }
      if (ch === "\n") {
        this.line += 1;
        this.i += 1;
        return;
      }
      this.i += 1;
    }
  }

  private tryScanSwiftRawString(): boolean {
    let hashes = 0;
    while (this.i + hashes < this.len && this.source[this.i + hashes] === "#") hashes += 1;
    if (this.source[this.i + hashes] !== '"') return false;

    const start = this.i;
    const startLine = this.line;
    const isMultiline =
      this.source[this.i + hashes + 1] === '"' && this.source[this.i + hashes + 2] === '"';
    const openQuotes = isMultiline ? 3 : 1;
    this.i += hashes + openQuotes;
    const closing = '"'.repeat(openQuotes) + "#".repeat(hashes);
    const escapePrefix = `\\${"#".repeat(hashes)}`;
    let chunkStart = this.i;
    let buf = "";

    while (this.i < this.len) {
      if (this.source.startsWith(escapePrefix, this.i)) {
        const afterEscape = this.i + escapePrefix.length;
        if (this.source[afterEscape] === "(") {
          buf += this.source.slice(chunkStart, this.i);
          this.i = afterEscape + 1;
          this.scanUntil(")");
          chunkStart = this.i;
          continue;
        }
        if (this.source[afterEscape] === "\n") this.line += 1;
        this.i = Math.min(this.len, afterEscape + 1);
        continue;
      }
      if (this.source.startsWith(closing, this.i)) {
        buf += this.source.slice(chunkStart, this.i);
        this.i += closing.length;
        this.tokens.push({ start, end: this.i, line: startLine, content: buf, raw: true });
        return true;
      }
      if (this.source[this.i] === "\n") this.line += 1;
      this.i += 1;
    }
    return true;
  }

  private scanDartRawString(quote: string): void {
    const start = this.i;
    const startLine = this.line;
    const isTriple = this.source[this.i + 2] === quote && this.source[this.i + 3] === quote;
    const closing = isTriple ? quote.repeat(3) : quote;
    this.i += 1 + closing.length;
    const contentStart = this.i;

    while (this.i < this.len) {
      if (this.source.startsWith(closing, this.i)) {
        const content = this.source.slice(contentStart, this.i);
        this.i += closing.length;
        this.tokens.push({ start, end: this.i, line: startLine, content, raw: true });
        return;
      }
      if (this.source[this.i] === "\n") this.line += 1;
      this.i += 1;
    }
  }

  private scanTripleQuotedString(quote: string): void {
    const start = this.i;
    const startLine = this.line;
    this.i += 3;
    let chunkStart = this.i;
    let buf = "";

    while (this.i < this.len) {
      const ch = this.source[this.i];
      if (this.opts.tripleQuoteSupportsEscapes && ch === "\\") {
        const next = this.source[this.i + 1];
        if (this.opts.swiftInterpolation && next === "(") {
          buf += this.source.slice(chunkStart, this.i);
          this.i += 2;
          this.scanUntil(")");
          chunkStart = this.i;
          continue;
        }
        if (next === "\n") this.line += 1;
        this.i += 2;
        continue;
      }
      if (ch === quote && this.source[this.i + 1] === quote && this.source[this.i + 2] === quote) {
        if (this.opts.tripleQuoteSupportsEscapes) {
          buf += this.source.slice(chunkStart, this.i);
          this.i += 3;
          this.tokens.push({ start, end: this.i, line: startLine, content: buf, raw: false });
          return;
        }
        // In Kotlin, 4+ consecutive quotes at the end of a raw string belong to content except the last 3.
        let quoteRun = 3;
        while (this.i + quoteRun < this.len && this.source[this.i + quoteRun] === quote) {
          quoteRun += 1;
        }
        buf += this.source.slice(chunkStart, this.i + quoteRun - 3);
        this.i += quoteRun;
        this.tokens.push({ start, end: this.i, line: startLine, content: buf, raw: true });
        return;
      }
      if (this.opts.kotlinInterpolation && ch === "$" && this.source[this.i + 1] === "{") {
        buf += this.source.slice(chunkStart, this.i);
        this.i += 2;
        this.scanUntil("}");
        chunkStart = this.i;
        continue;
      }
      if (ch === "\n") this.line += 1;
      this.i += 1;
    }
  }

  private scanQuotedString(quote: string): void {
    const start = this.i;
    const startLine = this.line;
    this.i += 1;
    let chunkStart = this.i;
    let buf = "";

    while (this.i < this.len) {
      const ch = this.source[this.i];
      if (ch === "\\") {
        const next = this.source[this.i + 1];
        if (this.opts.swiftInterpolation && next === "(") {
          buf += this.source.slice(chunkStart, this.i);
          this.i += 2;
          this.scanUntil(")");
          chunkStart = this.i;
          continue;
        }
        if (next === "\n") this.line += 1;
        this.i += 2;
        continue;
      }
      if (this.opts.kotlinInterpolation && ch === "$" && this.source[this.i + 1] === "{") {
        buf += this.source.slice(chunkStart, this.i);
        this.i += 2;
        this.scanUntil("}");
        chunkStart = this.i;
        continue;
      }
      if (ch === quote) {
        buf += this.source.slice(chunkStart, this.i);
        this.i += 1;
        this.tokens.push({ start, end: this.i, line: startLine, content: buf, raw: false });
        return;
      }
      if (ch === "\n") this.line += 1;
      this.i += 1;
    }
  }
}

export function sourceStrings(filePath: string, source: string): StringToken[] {
  return new SourceStringLexer(source, optionsForFile(filePath)).scanAll();
}

const JSON_KEY_FRAGMENT_RE = /[{,]\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*:/g;

export function findWireFormatViolationsInSource(
  filePath: string,
  source: string,
  protocolFields: ReadonlySet<string>,
): WireFormatViolation[] {
  const violations: WireFormatViolation[] = [];
  for (const token of sourceStrings(filePath, source)) {
    const normalized = token.raw ? token.content : token.content.replace(/\\"/g, '"');
    JSON_KEY_FRAGMENT_RE.lastIndex = 0;
    for (
      let match = JSON_KEY_FRAGMENT_RE.exec(normalized);
      match;
      match = JSON_KEY_FRAGMENT_RE.exec(normalized)
    ) {
      const field = match[1];
      if (field && protocolFields.has(field)) {
        violations.push({
          file: filePath,
          line: token.line,
          field,
          snippet: match[0],
        });
      }
    }
  }
  return violations;
}

function collectSourceFiles(
  rootDir: string,
  excludedDirNames: ReadonlySet<string>,
  out: string[],
): void {
  if (!existsSync(rootDir)) return;
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (excludedDirNames.has(entry.name)) continue;
      collectSourceFiles(join(rootDir, entry.name), excludedDirNames, out);
    } else if (entry.isFile() && SOURCE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      out.push(join(rootDir, entry.name));
    }
  }
}

function normalizeExcluded(repoRoot: string, excludedFiles: ReadonlySet<string>): Set<string> {
  const normalized = new Set<string>();
  for (const file of excludedFiles) {
    const rel = isAbsolute(file) ? relative(repoRoot, file) : file;
    normalized.add(rel.replaceAll("\\", "/"));
  }
  return normalized;
}

export function sdkSourceFiles(
  repoRoot: string,
  excludedFiles: ReadonlySet<string> = new Set(),
): string[] {
  const files: string[] = [];

  collectSourceFiles(resolve(repoRoot, "sdk/ios/Sources"), new Set(), files);
  collectSourceFiles(
    resolve(repoRoot, "sdk/android"),
    new Set(["build", "bin", ".gradle", "test", "androidTest"]),
    files,
  );
  collectSourceFiles(
    resolve(repoRoot, "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources"),
    new Set(),
    files,
  );
  collectSourceFiles(
    resolve(repoRoot, "sdk/flutter/mobileuse_flutter/android/src"),
    new Set(["test", "androidTest"]),
    files,
  );
  collectSourceFiles(resolve(repoRoot, "sdk/flutter/mobileuse_flutter/lib"), new Set(), files);

  if (excludedFiles.size === 0) return files;
  const excluded = normalizeExcluded(repoRoot, excludedFiles);
  return files.filter((file) => !excluded.has(relative(repoRoot, file).replaceAll("\\", "/")));
}

export function checkSdkWireFormat(
  repoRoot: string,
  defs: readonly TypeDef[],
  excludedFiles: ReadonlySet<string> = new Set(),
): WireFormatViolation[] {
  const protocolFields = collectProtocolFieldNames(defs);
  const violations: WireFormatViolation[] = [];
  for (const file of sdkSourceFiles(repoRoot, excludedFiles)) {
    const source = readFileSync(file, "utf8");
    const relPath = relative(repoRoot, file);
    violations.push(...findWireFormatViolationsInSource(relPath, source, protocolFields));
  }
  return violations;
}
