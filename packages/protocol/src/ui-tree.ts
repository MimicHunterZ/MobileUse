import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  NodeExtensionsSchema,
  type RawNode,
  type UiGetTreeResult,
  UiGetTreeResultSchema,
} from "../../../protocol/schema/index.ts";
import { compileMessage, gestureChildren, gestureNode } from "./recursive-check.ts";

const result = compileMessage(UiGetTreeResultSchema);
const extensions = compileMessage(NodeExtensionsSchema);

export function validDiffFields(fields: Record<string, unknown>): boolean {
  const { parent, visibility, ext } = fields;
  if (typeof parent === "string" && !Number.isSafeInteger(Number(parent.slice(1)))) return false;
  if (
    visibility &&
    typeof visibility === "object" &&
    "byId" in visibility &&
    !validId(visibility.byId)
  )
    return false;
  if (ext == null) return true;
  if (!extensions.Check(ext)) return false;
  const { touch, occlusion } = ext as NonNullable<RawNode["ext"]>;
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
  const variant = schema.anyOf.find((member: TSchema) => Value.Check(member.properties[key], tag));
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

function extensionError(tree: UiGetTreeResult): string | undefined {
  const pending = tree.roots.toReversed();
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.ext && !extensions.Check(node.ext)) {
      const detail = describeError("ext", extensions.Schema(), node.ext);
      return `Invalid SDK node ${node.id} ${detail}`;
    }
    if (node.children) {
      for (const child of node.children.toReversed()) pending.push(child);
    }
  }
}

export function isUiGetTreeResult(value: unknown): value is UiGetTreeResult {
  return result.Check(value) && extensionError(value as UiGetTreeResult) === undefined;
}

export function validateCompleteTree(
  value: unknown,
):
  | { ok: true; value: UiGetTreeResult }
  | { ok: false; code: "PROTOCOL_MISMATCH" | "TIMEOUT"; message: string } {
  if (!result.Check(value)) {
    return { ok: false, code: "PROTOCOL_MISMATCH", message: "Invalid SDK tree" };
  }
  const tree = value as UiGetTreeResult;
  if (tree.truncated) {
    return { ok: false, code: "TIMEOUT", message: "SDK returned an incomplete tree" };
  }
  const message = extensionError(tree);
  if (message) return { ok: false, code: "PROTOCOL_MISMATCH", message };
  return { ok: true, value: tree };
}
