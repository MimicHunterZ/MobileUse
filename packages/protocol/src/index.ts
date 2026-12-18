import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  DaemonMethod,
  type DaemonMethodName,
  type DaemonParams,
  DEFAULT_TREE_FORMAT,
  daemonContracts,
  type GestureBinding,
  GestureBindingSchema,
  type InputParams,
  type InputResult,
  type JsonValue,
  type RawNode,
  type RpcCancel,
  type RpcErrorResponse,
  type RpcEvent,
  type RpcMessage,
  RpcMessageSchema,
  type RpcRequest,
  type RpcSuccessResponse,
  type SessionHelloParams,
  SessionHelloParamsSchema,
  type UiGetTreeResult,
  UiGetTreeResultSchema,
} from "../../../protocol/schema/index.ts";

import { compileMessage } from "./recursive-check.ts";

export * from "../../../protocol/schema/index.ts";
export { stringifyJson } from "./stringify.ts";

export type RpcMessageKind =
  | { kind: "request"; value: RpcRequest }
  | { kind: "successResponse"; value: RpcSuccessResponse }
  | { kind: "errorResponse"; value: RpcErrorResponse }
  | { kind: "cancel"; value: RpcCancel }
  | { kind: "event"; value: RpcEvent };

/**
 * Classifies a validated RpcMessage using key presence so that
 * `{"id":"1","result":null}` is never confused with a cancel frame `{"id":"1"}`.
 */
export function classifyRpcMessage(message: RpcMessage): RpcMessageKind {
  if ("method" in message) {
    if ("id" in message) {
      return { kind: "request", value: message as RpcRequest };
    }
    return { kind: "event", value: message as RpcEvent };
  }
  if ("error" in message) {
    return { kind: "errorResponse", value: message as RpcErrorResponse };
  }
  if ("result" in message) {
    return { kind: "successResponse", value: message as RpcSuccessResponse };
  }
  return { kind: "cancel", value: message as RpcCancel };
}

export function checkSchema<T>(schema: TSchema, value: unknown): value is T {
  return Value.Check(schema, value);
}

export function validateSchema<T>(
  schema: TSchema,
  value: unknown,
): { ok: true; value: T } | { ok: false; errors: string[] } {
  if (Value.Check(schema, value)) {
    return { ok: true, value: value as T };
  }
  const errors = [...Value.Errors(schema, value)].map(
    (err) => `${err.path || "/"}: ${err.message}`,
  );
  return { ok: false, errors };
}

export function matchesDaemonResult<M extends DaemonMethodName>(
  method: M,
  params: DaemonParams<M>,
  value: JsonValue,
): boolean {
  if (method === DaemonMethod.INPUT) {
    return (
      Value.Check(daemonContracts[DaemonMethod.INPUT].result, value) &&
      matchesReceipt(params as InputParams, value)
    );
  }
  if (method !== DaemonMethod.TREE_GET && method !== DaemonMethod.CLI_HELLO) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (method === DaemonMethod.CLI_HELLO) {
    return "protocol" in params && value.protocol === params.protocol;
  }
  const format = ("format" in params && params.format) || DEFAULT_TREE_FORMAT;
  if (format === "json") return Array.isArray(value.tree) && !("text" in value || "yaml" in value);
  return (
    typeof value[format] === "string" &&
    !("tree" in value || (format === "text" ? "yaml" : "text") in value)
  );
}

function matchesReceipt(input: InputParams, data: InputResult): boolean {
  if (input.action === "key") return "key" in data && data.key === input.key;
  if ("key" in data || (input.action === "swipe") !== (data.end !== undefined)) return false;
  return input.target !== "center" && "ref" in input.target
    ? "target" in data && data.target === `@${input.target.ref}`
    : !("target" in data);
}

const rpcMessage = compileMessage(RpcMessageSchema);
const uiGetTreeResult = compileMessage(UiGetTreeResultSchema);

export function isRpcMessage(value: unknown): value is RpcMessage {
  return rpcMessage.Check(value);
}

export function isSessionHelloParams(value: unknown): value is SessionHelloParams {
  return Value.Check(SessionHelloParamsSchema, value);
}

export function isUiGetTreeResult(value: unknown): value is UiGetTreeResult {
  return uiGetTreeResult.Check(value);
}

export function gestureBinding(node: RawNode): GestureBinding | undefined {
  const binding = node.ext?.gesture;
  return binding && checkSchema<GestureBinding>(GestureBindingSchema, binding)
    ? binding
    : undefined;
}

export function isPageContentNode(node: RawNode): boolean {
  const { state } = node;
  const gesture = gestureBinding(node);
  return Boolean(
    node.actions.length ||
      node.text ||
      node.value ||
      node.label ||
      node.hint ||
      node.testId ||
      state.scrollable ||
      state.selected ||
      state.focused ||
      state.checked !== undefined ||
      !state.enabled ||
      node.role ||
      (gesture && gesture.tree.kind !== "physicalButtonPress") ||
      node.visibility?.kind === "blocked",
  );
}
