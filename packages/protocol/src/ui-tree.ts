import { KindGuard, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  NodeMetadataSchema,
  type RawNode,
  type UiGetTreeResult,
  UiGetTreeResultSchema,
} from "../../../protocol/schema/index.ts";
import { compileMessage, gestureChildren, gestureNode } from "./recursive-check.ts";

const result = compileMessage(UiGetTreeResultSchema);
const metadata = compileMessage(NodeMetadataSchema);

export function validDiffFields(fields: Record<string, unknown>): boolean {
  const { parent, visibility } = fields;
  if (typeof parent === "string" && !Number.isSafeInteger(Number(parent.slice(1)))) return false;
  if (
    visibility &&
    typeof visibility === "object" &&
    "byId" in visibility &&
    !validId(visibility.byId)
  )
    return false;
  const { touch, occlusion } = fields as Partial<RawNode>;
  if (touch?.blockerIds?.some((id) => !validId(id))) return false;
  return !occlusion?.blockers.some((blocker) => !validId(blocker.byId));
}

function validId(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function describeError(prefix: string, schema: TSchema, value: unknown): string {
  const error = Value.Errors(schema, value).First();
  if (!error) return `${prefix}: invalid value`;
  const path = prefix + error.path.replace(/\/(\d+)(?=\/|$)/g, "[$1]").replaceAll("/", ".");
  if (error.schema.$id === "GestureTree") return describeGesture(path, error.value);
  if (error.schema.$id === "HitPathElement") {
    return describeVariant(path, error.schema, error.value, "verb");
  }
  return `${path}: ${error.message}`;
}

function describeVariant(path: string, schema: TSchema, value: unknown, key: string): string {
  if (!value || typeof value !== "object") return `${path}: expected object`;
  const tag = Reflect.get(value, key);
  if (!KindGuard.IsUnion(schema)) return `${path}: expected union`;
  const variant = schema.anyOf.find((member) => {
    if (!KindGuard.IsObject(member)) return false;
    const discriminator = member.properties[key];
    return discriminator !== undefined && Value.Check(discriminator, tag);
  });
  return variant ? describeError(path, variant, value) : `${path}.${key}: invalid discriminator`;
}

function describeGesture(path: string, root: unknown): string {
  const pending = [{ node: root, path }];
  for (let item = pending.pop(); item; item = pending.pop()) {
    if (!gestureNode.Check(item.node)) {
      return describeVariant(item.path, gestureNode.Schema(), item.node, "kind");
    }
    const children = gestureChildren(item.node as object);
    for (let i = children.length - 1; i >= 0; i--) {
      pending.push({ node: children[i], path: `${item.path}.children[${i}]` });
    }
  }
  return `${path}: invalid gesture`;
}

function metadataError(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("roots" in value) || !Array.isArray(value.roots))
    return;
  const pending: unknown[] = value.roots.toReversed();
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || !("id" in node) || typeof node.id !== "number") return;
    const id = node.id;
    if (!metadata.Check(node)) {
      const detail = describeError("", metadata.Schema(), node);
      return `Invalid SDK node ${id} ${detail.replace(/^\./, "")}`;
    }
    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children.toReversed()) pending.push(child);
    }
  }
  return undefined;
}

export function isUiGetTreeResult(value: unknown): value is UiGetTreeResult {
  return result.Check(value);
}

export function validateCompleteTree(
  value: unknown,
):
  | { ok: true; value: UiGetTreeResult }
  | { ok: false; code: "PROTOCOL_MISMATCH" | "TIMEOUT"; message: string } {
  if (!isUiGetTreeResult(value)) {
    const message = metadataError(value);
    if (
      !message ||
      !value ||
      typeof value !== "object" ||
      !("truncated" in value) ||
      value.truncated !== true
    ) {
      return { ok: false, code: "PROTOCOL_MISMATCH", message: message ?? "Invalid SDK tree" };
    }
  } else if (!value.truncated) {
    return { ok: true, value };
  }
  return { ok: false, code: "TIMEOUT", message: "SDK returned an incomplete tree" };
}
