import type { FieldType } from "../plan.ts";

const SWIFT_KEYWORDS = new Set([
  "associatedtype",
  "class",
  "deinit",
  "enum",
  "extension",
  "fileprivate",
  "func",
  "import",
  "init",
  "inout",
  "internal",
  "let",
  "open",
  "operator",
  "private",
  "precedencegroup",
  "protocol",
  "public",
  "rethrows",
  "static",
  "struct",
  "subscript",
  "typealias",
  "var",
  "break",
  "case",
  "catch",
  "continue",
  "default",
  "defer",
  "do",
  "else",
  "fallthrough",
  "for",
  "guard",
  "if",
  "in",
  "repeat",
  "return",
  "throw",
  "switch",
  "where",
  "while",
  "as",
  "false",
  "is",
  "nil",
  "self",
  "Self",
  "super",
  "throws",
  "true",
  "try",
]);

export function swiftIdent(name: string): string {
  return SWIFT_KEYWORDS.has(name) ? `\`${name}\`` : name;
}

export function toSwiftEnumCase(wireValue: string): string {
  if (/^[A-Z0-9_]+$/.test(wireValue)) {
    const parts = wireValue.toLowerCase().split("_");
    return (
      (parts[0] ?? "") +
      parts
        .slice(1)
        .map((p) => (p.length > 0 ? p.slice(0, 1).toUpperCase() + p.slice(1) : ""))
        .join("")
    );
  }
  return wireValue;
}

export function toSwiftCaseFromMember(unionName: string, memberName: string): string {
  const stripped = memberName.startsWith(unionName)
    ? memberName.slice(unionName.length)
    : memberName;
  const base = stripped.length > 0 ? stripped : memberName;
  const cleaned = unionName.startsWith("Rpc") && base.startsWith("Rpc") ? base.slice(3) : base;
  return cleaned.slice(0, 1).toLowerCase() + cleaned.slice(1);
}

const typeNames = {
  string: "String",
  boolean: "Bool",
  int: "Int",
  int64: "Int64",
  double: "Double",
  jsonValue: "JsonValue",
  jsonObject: "[String: JsonValue]",
  hostExtensions: "HostExtensions",
  evalData: "EvalData",
};

export function swiftType(type: FieldType, optional: boolean): string {
  let base: string;
  if (type.kind === "ref") base = type.name;
  else if (type.kind === "array") base = `[${swiftType(type.item, false)}]`;
  else base = typeNames[type.kind];
  return optional ? `${base}?` : base;
}

export function screamingToCamel(name: string): string {
  return name.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

export function swiftRawStringLiteral(text: string): string {
  let hashes = "#";
  while (text.includes(`"${hashes}`) || text.includes(`\\${hashes}`)) {
    hashes += "#";
  }
  return `${hashes}"${text}"${hashes}`;
}
