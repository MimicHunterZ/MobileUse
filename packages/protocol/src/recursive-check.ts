import { CloneType, Kind, KindGuard, type TSchema, Type, TypeRegistry } from "@sinclair/typebox";
import { type TypeCheck, TypeCompiler } from "@sinclair/typebox/compiler";
import {
  GestureBindingSchema,
  JsonValueSchema,
  PageNodeSchema,
  RawNodeSchema,
} from "../../../protocol/schema/index.ts";

function compile<T extends TSchema>(schema: T) {
  const copy = CloneType(schema);
  function replace(item: TSchema) {
    if (KindGuard.IsThis(item) && item.$ref === copy.$id) {
      Object.assign(item, Type.Unknown());
      return;
    }
    if (item !== copy && item.$id && checks.has(item.$id)) {
      item[Kind] = "MobileUse.Iterative";
      return;
    }
    for (const child of Object.values(item)) {
      if (child && typeof child === "object") replace(child);
    }
  }
  replace(copy);
  return TypeCompiler.Compile(copy);
}

// Short-lived CLI processes use only a few of the message schemas.
export function compileMessage<T extends TSchema>(
  schema: T,
): Pick<TypeCheck<T>, "Check" | "Schema"> {
  let compiled: TypeCheck<T> | undefined;
  const get = () => (compiled ??= compile(schema));
  return {
    Check: (value) => get().Check(value),
    Schema: () => get().Schema(),
  };
}

const checks = new Map<string, (value: unknown) => boolean>();
TypeRegistry.Set<TSchema>(
  "MobileUse.Iterative",
  (schema, value) => schema.$id !== undefined && (checks.get(schema.$id)?.(value) ?? false),
);

// Compile one level of each recursive schema, then validate every descendant with the same check.
function register(schema: TSchema, children: (node: object) => unknown[]) {
  const member = compileMessage(schema);
  checks.set(String(schema.$id), (root) => {
    const pending = [root];
    while (pending.length) {
      const value = pending.pop();
      if (!member.Check(value)) return false;
      if (value && typeof value === "object") {
        for (const child of children(value)) pending.push(child);
      }
    }
    return true;
  });
  return member;
}

register(JsonValueSchema, (node) => (Array.isArray(node) ? node : Object.values(node)));

export function gestureChildren(node: { kind?: string; children?: unknown[] }): unknown[] {
  switch (node.kind) {
    case "exclusive":
    case "sequence":
    case "simultaneous":
      return node.children ?? [];
    default:
      return [];
  }
}

export const gestureNode = register(GestureBindingSchema.properties.tree, gestureChildren);

for (const schema of [RawNodeSchema, PageNodeSchema]) {
  register(schema, (node: { children?: unknown[] }) => node.children ?? []);
}
