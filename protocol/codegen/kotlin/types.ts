import type { FieldType } from "../plan.ts";

const KOTLIN_KEYWORDS = new Set([
  "as",
  "break",
  "class",
  "continue",
  "do",
  "else",
  "false",
  "for",
  "fun",
  "if",
  "in",
  "interface",
  "is",
  "null",
  "object",
  "package",
  "return",
  "super",
  "this",
  "throw",
  "true",
  "try",
  "typealias",
  "typeof",
  "val",
  "var",
  "when",
  "while",
]);

export function kotlinIdent(name: string): string {
  return KOTLIN_KEYWORDS.has(name) ? `\`${name}\`` : name;
}

export function toEnumIdentifier(wireValue: string): string {
  return wireValue
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toUpperCase();
}

const typeNames = {
  string: "String",
  boolean: "Boolean",
  int: "Int",
  int64: "Long",
  double: "Double",
  jsonValue: "JsonValue",
  jsonObject: "Map<String, JsonValue>",
  hostExtensions: "HostExtensions",
  evalData: "EvalData",
};

export function kotlinType(type: FieldType, optional: boolean): string {
  let base: string;
  if (type.kind === "ref") base = type.name;
  else if (type.kind === "array") base = `List<${kotlinType(type.item, false)}>`;
  else base = typeNames[type.kind];
  return optional ? `${base}?` : base;
}

export function kotlinStringLiteral(text: string): string {
  return JSON.stringify(text).replace(/\$/g, "\\$");
}
