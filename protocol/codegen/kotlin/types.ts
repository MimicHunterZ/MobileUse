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

export function kotlinType(type: FieldType, optional: boolean): string {
  let base: string;
  switch (type.kind) {
    case "string":
      base = "String";
      break;
    case "boolean":
      base = "Boolean";
      break;
    case "int":
      base = "Int";
      break;
    case "int64":
      base = "Long";
      break;
    case "double":
      base = "Double";
      break;
    case "jsonValue":
      base = "JsonValue";
      break;
    case "jsonObject":
      base = "Map<String, JsonValue>";
      break;
    case "hostExtensions":
      base = "HostExtensions";
      break;
    case "evalData":
      base = "EvalData";
      break;
    case "ref":
      base = type.name;
      break;
    case "array":
      base = `List<${kotlinType(type.item, false)}>`;
      break;
  }
  return optional ? `${base}?` : base;
}

export function kotlinStringLiteral(text: string): string {
  return JSON.stringify(text).replace(/\$/g, "\\$");
}

export function pascalCase(name: string): string {
  return name.slice(0, 1).toUpperCase() + name.slice(1);
}
