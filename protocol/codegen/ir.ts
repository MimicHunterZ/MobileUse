import type { TSchema } from "@sinclair/typebox";

export type FieldType =
  | { kind: "string" }
  | { kind: "boolean" }
  | { kind: "int" }
  | { kind: "int64" }
  | { kind: "double" }
  | { kind: "jsonValue" }
  | { kind: "jsonObject" }
  | { kind: "ref"; name: string }
  | { kind: "array"; item: FieldType };

export interface FieldDef {
  name: string;
  type: FieldType;
  required: boolean;
  nullable: boolean;
  literalString?: string;
}

export interface StringEnumDef {
  kind: "stringEnum";
  name: string;
  values: string[];
}

export interface ObjectDef {
  kind: "object";
  name: string;
  fields: FieldDef[];
  mutable?: boolean;
  strictKeys?: boolean;
}

export interface DiscriminatedUnionDef {
  kind: "discriminatedUnion";
  name: string;
  discriminator: string;
  variants: { tagValue: string; memberName: string }[];
}

export interface ShapeUnionVariant {
  memberName: string;
  requiredKeys: string[];
  forbiddenKeys: string[];
}

export interface ShapeUnionDef {
  kind: "shapeUnion";
  name: string;
  variants: ShapeUnionVariant[];
}

export type TypeDef = StringEnumDef | ObjectDef | DiscriminatedUnionDef | ShapeUnionDef;

export function references(def: TypeDef): string[] {
  if (def.kind === "stringEnum") return [];
  if (def.kind !== "object") return def.variants.map((variant) => variant.memberName);
  const refs = def.fields.flatMap(({ type }) => {
    while (type.kind === "array") type = type.item;
    return type.kind === "ref" ? [type.name] : [];
  });
  // EvalData wraps typed values behind the schema's open JSON field.
  if (def.name === "EvalValue") refs.push("EvalHandle", "EvalValueSummary");
  return refs;
}

export function reachableTypes(
  byName: ReadonlyMap<string, TypeDef>,
  roots: readonly string[],
  dependencies: (def: TypeDef) => readonly string[],
): Set<string> {
  const reachable = new Set<string>();
  const pending = [...roots];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (reachable.has(name)) continue;
    const def = byName.get(name);
    if (!def) continue;
    reachable.add(name);
    for (const ref of dependencies(def)) pending.push(ref);
  }
  return reachable;
}

interface RawJsonSchema {
  $id?: string;
  $ref?: string;
  type?: string;
  format?: string;
  const?: unknown;
  anyOf?: RawJsonSchema[];
  properties?: Record<string, RawJsonSchema>;
  required?: string[];
  items?: RawJsonSchema | RawJsonSchema[];
  readOnly?: boolean;
  additionalProperties?: boolean | RawJsonSchema;
}

function isStringLiteral(schema: RawJsonSchema): schema is RawJsonSchema & { const: string } {
  return typeof schema.const === "string";
}

function isIntLiteral(schema: RawJsonSchema): schema is RawJsonSchema & { const: number } {
  return typeof schema.const === "number" && Number.isInteger(schema.const);
}

function parseFieldType(
  schema: RawJsonSchema,
  selfName: string,
): {
  type: FieldType;
  nullable: boolean;
  literalString?: string;
} {
  if (schema.$id === "JsonValue" || schema.$ref === "JsonValue") {
    return { type: { kind: "jsonValue" }, nullable: false };
  }
  if (schema.$id === "JsonObject" || schema.$ref === "JsonObject") {
    return { type: { kind: "jsonObject" }, nullable: false };
  }
  if (schema.$ref) {
    return { type: { kind: "ref", name: schema.$ref }, nullable: false };
  }
  if (schema.$id && schema.$id !== selfName) {
    return { type: { kind: "ref", name: schema.$id }, nullable: false };
  }
  if (isStringLiteral(schema)) {
    return { type: { kind: "string" }, nullable: false, literalString: schema.const };
  }
  if (schema.anyOf) {
    // Check T | null
    const nonNull = schema.anyOf.filter((s) => s.type !== "null");
    const hasNull = nonNull.length !== schema.anyOf.length;
    if (hasNull && nonNull.length === 1 && nonNull[0]) {
      const inner = parseFieldType(nonNull[0], selfName);
      return { ...inner, nullable: true };
    }
    // Check integer literal union (e.g. 0 | 90 | 180 | 270)
    if (schema.anyOf.every(isIntLiteral)) {
      return { type: { kind: "int" }, nullable: false };
    }
    throw new Error(`Unsupported inline union in ${selfName}: ${JSON.stringify(schema)}`);
  }
  switch (schema.type) {
    case "string":
      return { type: { kind: "string" }, nullable: false };
    case "boolean":
      return { type: { kind: "boolean" }, nullable: false };
    case "integer":
      return {
        type: { kind: schema.format === "int64" ? "int64" : "int" },
        nullable: false,
      };
    case "number":
      return { type: { kind: "double" }, nullable: false };
    case "array": {
      if (!schema.items) {
        throw new Error(`Array missing items in ${selfName}`);
      }
      if (Array.isArray(schema.items)) {
        const name = schema.items[0]?.$ref;
        if (!name || !schema.items.every((entry) => entry.$ref === name)) {
          throw new Error(`Unsupported tuple in ${selfName}`);
        }
        return { type: { kind: "array", item: { kind: "ref", name } }, nullable: false };
      }
      const item = parseFieldType(schema.items, selfName);
      if (item.nullable) {
        throw new Error(`Nullable array items not supported in ${selfName}`);
      }
      return { type: { kind: "array", item: item.type }, nullable: false };
    }
    default:
      throw new Error(`Unsupported field schema in ${selfName}: ${JSON.stringify(schema)}`);
  }
}

export function buildIR(schemas: readonly TSchema[]): TypeDef[] {
  const defs: TypeDef[] = [];
  for (const raw of schemas) {
    const s = raw as unknown as RawJsonSchema;
    const name = s.$id;
    if (!name) {
      throw new Error(`Top-level schema missing $id: ${JSON.stringify(s)}`);
    }

    if (s.type === "object" && s.properties) {
      const requiredSet = new Set(s.required ?? []);
      const fields: FieldDef[] = Object.entries(s.properties).map(([fieldName, fieldSchema]) => {
        return {
          name: fieldName,
          required: requiredSet.has(fieldName),
          ...parseFieldType(fieldSchema, name),
        };
      });
      defs.push({
        kind: "object",
        name,
        fields,
        mutable: s.readOnly === false,
        strictKeys: s.additionalProperties === false,
      });
      continue;
    }

    if (s.anyOf) {
      if (s.anyOf.every(isStringLiteral)) {
        defs.push({
          kind: "stringEnum",
          name,
          values: s.anyOf.map((v) => v.const),
        });
        continue;
      }

      const variantsList = s.anyOf;
      if (
        variantsList.every((v) => typeof v.$id === "string" && v.type === "object" && v.properties)
      ) {
        // Detect discriminator field (e.g. "kind") shared across all variants as a string literal
        const candidateKeys = Object.keys(variantsList[0]?.properties ?? {});
        const discriminator = candidateKeys.find((key) =>
          variantsList.every((variant) => {
            const prop = variant.properties?.[key];
            return prop !== undefined && isStringLiteral(prop);
          }),
        );

        if (discriminator) {
          defs.push({
            kind: "discriminatedUnion",
            name,
            discriminator,
            variants: variantsList.map((variant) => {
              const prop = variant.properties?.[discriminator];
              if (!prop || !isStringLiteral(prop) || !variant.$id) {
                throw new Error(`Invalid discriminated variant in ${name}`);
              }
              return {
                tagValue: prop.const,
                memberName: variant.$id,
              };
            }),
          });
          continue;
        }

        // Shape-based union (RpcResponse, RpcMessage)
        const variants = buildShapeUnionVariants(name, variantsList);
        defs.push({
          kind: "shapeUnion",
          name,
          variants,
        });
        continue;
      }
    }

    throw new Error(`Unsupported top-level schema "${name}": ${JSON.stringify(s)}`);
  }

  return defs;
}

function buildShapeUnionVariants(unionName: string, members: RawJsonSchema[]): ShapeUnionVariant[] {
  // Sort by number of required keys descending so more specific shapes match first
  // (e.g. RpcRequest {id, method} before RpcEvent {method} and RpcCancel {id})
  const parsed = members.map((m) => {
    const memberName = m.$id;
    if (!memberName) {
      throw new Error(`Shape union member in ${unionName} missing $id`);
    }
    const requiredKeys = [...(m.required ?? [])];
    const allKeys = new Set(Object.keys(m.properties ?? {}));
    return { memberName, requiredKeys, allKeys };
  });

  // Compute keys that belong to other variants but NOT this variant to make matching unambiguous
  const allUnionKeys = new Set(parsed.flatMap((p) => [...p.allKeys]));
  parsed.sort((a, b) => b.requiredKeys.length - a.requiredKeys.length);

  // Verify no two members have identical requiredKeys
  const seen = new Set<string>();
  for (const p of parsed) {
    const sig = [...p.requiredKeys].sort().join(",");
    if (seen.has(sig)) {
      throw new Error(
        `Ambiguous shape union "${unionName}": multiple variants share required keys [${sig}]`,
      );
    }
    seen.add(sig);
  }

  return parsed.map((p) => ({
    memberName: p.memberName,
    requiredKeys: p.requiredKeys,
    forbiddenKeys: [...allUnionKeys].filter((k) => !p.allKeys.has(k)),
  }));
}
