import type { FieldDef, FieldType, ObjectDef, TypeDef } from "./ir.ts";

export const STREAM_ENCODE_ROOTS = ["UiGetTreeResult", "EvalValue"] as const;

export interface StreamContext {
  byName: Map<string, TypeDef>;
  streamable: Set<string>;
  recursiveFieldByObject: Map<string, FieldDef>;
}

function collectTypeRefs(type: FieldType, out: Set<string>): void {
  if (type.kind === "ref") {
    out.add(type.name);
  } else if (type.kind === "array") {
    collectTypeRefs(type.item, out);
  }
}

function findSelfRecursiveFields(def: ObjectDef): FieldDef[] {
  return def.fields.filter(
    (f) =>
      (f.type.kind === "ref" && f.type.name === def.name) ||
      (f.type.kind === "array" && f.type.item.kind === "ref" && f.type.item.name === def.name),
  );
}

export function isFieldAlwaysPresent(field: FieldDef): boolean {
  return field.literalString !== undefined || (field.required && !field.nullable);
}

export function buildStreamContext(
  defs: readonly TypeDef[],
  roots: readonly string[],
): StreamContext {
  const byName = new Map(defs.map((d) => [d.name, d]));
  for (const root of roots) {
    if (!byName.has(root)) {
      throw new Error(`Stream JSON encode root "${root}" not found in protocol schemas`);
    }
  }
  const streamable = new Set<string>();
  const stack = [...roots];

  while (stack.length > 0) {
    const name = stack.pop();
    if (!name || streamable.has(name)) continue;
    const def = byName.get(name);
    if (!def) continue;
    if (def.kind === "shapeUnion") {
      throw new Error(
        `Stream JSON encoding does not support shapeUnion "${def.name}" reachable from [${roots.join(", ")}]`,
      );
    }
    streamable.add(name);
    if (def.kind === "object") {
      const refs = new Set<string>();
      for (const f of def.fields) collectTypeRefs(f.type, refs);
      if (def.name === "EvalValue") {
        if (byName.has("EvalHandle")) refs.add("EvalHandle");
        if (byName.has("EvalValueSummary")) refs.add("EvalValueSummary");
      }
      for (const r of refs) stack.push(r);
    } else if (def.kind === "discriminatedUnion") {
      for (const v of def.variants) stack.push(v.memberName);
    }
  }

  const recursiveFieldByObject = new Map<string, FieldDef>();
  for (const def of defs) {
    if (def.kind !== "object" || !streamable.has(def.name)) continue;
    const recFields = findSelfRecursiveFields(def);
    if (recFields.length === 0) continue;
    if (recFields.length > 1) {
      throw new Error(
        `Streamable self-recursive object "${def.name}" may only have one self-recursive field`,
      );
    }
    const rec = recFields[0];
    if (rec?.type.kind !== "array" || (rec.required && !rec.nullable)) {
      throw new Error(
        `Self-recursive field "${def.name}.${rec?.name}" must be an optional array for iterative streaming`,
      );
    }
    const nonRecursiveFields = def.fields.filter((f) => f !== rec);
    const firstNonRecursive = nonRecursiveFields[0];
    if (!firstNonRecursive || !isFieldAlwaysPresent(firstNonRecursive)) {
      throw new Error(
        `Self-recursive streamable object "${def.name}" must start with an always-present non-recursive field`,
      );
    }
    recursiveFieldByObject.set(def.name, rec);
  }

  // Validate self-recursive objects are only referenced as array elements and never as union variants.
  for (const def of defs) {
    if (!streamable.has(def.name)) continue;
    if (def.kind === "discriminatedUnion") {
      for (const v of def.variants) {
        if (recursiveFieldByObject.has(v.memberName)) {
          throw new Error(
            `Self-recursive streamable object "${v.memberName}" cannot be a variant of union "${def.name}"`,
          );
        }
      }
    } else if (def.kind === "object") {
      for (const f of def.fields) {
        if (f.type.kind === "ref" && recursiveFieldByObject.has(f.type.name)) {
          throw new Error(
            `Self-recursive streamable object "${f.type.name}" must be referenced as an array in "${def.name}.${f.name}"`,
          );
        }
      }
    }
  }

  return { byName, streamable, recursiveFieldByObject };
}
