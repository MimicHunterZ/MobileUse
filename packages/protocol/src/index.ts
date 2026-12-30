import { type Static, type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  DaemonMethod,
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  DEFAULT_INPUT_FORMAT,
  DEFAULT_TREE_FORMAT,
  daemonContracts,
  type EditorInput,
  type ErrorCode,
  type EvalErrorData,
  EvalErrorDataSchema,
  type EvalReleaseResult,
  EvalReleaseResultSchema,
  type EvalValue,
  EvalValueSchema,
  type FlutterEvalResolveResult,
  FlutterEvalResolveResultSchema,
  type GestureTracks,
  type InputErrorData,
  InputErrorDataSchema,
  type InputParams,
  type InputResult,
  type IosEvalResolveResult,
  IosEvalResolveResultSchema,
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
  TreeGetJsonResultSchema,
  TreeGetTextResultSchema,
  TreeGetYamlResultSchema,
  type UiLocateResult,
  UiLocateResultSchema,
} from "../../../protocol/schema/index.ts";

import { compileMessage } from "./recursive-check.ts";
import { validDiffFields } from "./ui-tree.ts";

export * from "../../../protocol/schema/index.ts";
export { stringifyJson, stringifyJsonIterative } from "./stringify.ts";
export { isUiGetTreeResult, validateCompleteTree } from "./ui-tree.ts";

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

export function checkSchema<T extends TSchema>(schema: T, value: unknown): value is Static<T> {
  return Value.Check(schema, value);
}

export function isUiLocateResult(value: unknown): value is UiLocateResult {
  if (!checkSchema(UiLocateResultSchema, value)) return false;
  if (value.kind === "flutter") {
    let previous = -1;
    for (const site of value.calls) {
      if (
        !Number.isSafeInteger(site.depth) ||
        site.depth <= previous ||
        (site.depth > 0 && !site.local)
      )
        return false;
      previous = site.depth;
    }
  }
  if (value.kind !== "xmlSource") return true;
  const { origin, owner, resource, sourcePath } = value;
  const layout = sourcePath.slice(sourcePath.lastIndexOf("/") + 1, -4);
  if (!resource.endsWith(`:layout/${layout}`)) return false;
  if (origin === "project") return /^:(?:[\w.-]+(?::[\w.-]+)*)?$/.test(owner);
  return /^[\w.-]+:[\w.-]+:[\w.+-]+$/.test(owner) && /^res\/layout[^/]*\/[^/]+$/.test(sourcePath);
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

// The daemon already validated the recursive nodes before publishing the snapshot.
const treeMetadata = Type.Omit(TreeGetJsonResultSchema, ["tree", "pages"]);
const inputResult = compileMessage(daemonContracts[DaemonMethod.INPUT].result);
const evalResult = compileMessage(daemonContracts[DaemonMethod.EVAL].result);
const evalValue = compileMessage(EvalValueSchema);

export function isEvalValue(value: unknown): value is EvalValue {
  return evalValue.Check(value);
}

export function isIosEvalResolveResult(
  bound: boolean,
  value: unknown,
): value is IosEvalResolveResult {
  return checkSchema(IosEvalResolveResultSchema, value) && (value.address !== undefined) === bound;
}

export function isEvalReleaseResult(value: unknown): value is EvalReleaseResult {
  return checkSchema(EvalReleaseResultSchema, value);
}

export function isFlutterEvalResolveResult(value: unknown): value is FlutterEvalResolveResult {
  return checkSchema(FlutterEvalResolveResultSchema, value);
}

export function matchesEvalError(code: ErrorCode, data: unknown): data is EvalErrorData {
  if (!checkSchema(EvalErrorDataSchema, data)) return false;
  if (code === "EVAL_FAILED") return data.execution === "failed";
  if (data.execution === "failed") return false;
  if (data.execution === "unknown")
    return ["TIMEOUT", "DISCONNECTED", "LOCK_REQUIRED", "PROTOCOL_MISMATCH", "INTERNAL"].includes(
      code,
    );
  return true;
}

export function matchesDaemonResult<M extends DaemonMethodName>(
  method: M,
  params: DaemonParams<M>,
  value: JsonValue,
): value is DaemonResult<M> & JsonValue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (method === DaemonMethod.TREE_GET) {
    const format = ("format" in params && params.format) || DEFAULT_TREE_FORMAT;
    if (format === "text") return Value.Check(TreeGetTextResultSchema, value);
    if (format === "yaml") return Value.Check(TreeGetYamlResultSchema, value);
    const { tree, pages, ...metadata } = value;
    return (
      Array.isArray(tree) &&
      (pages === undefined || Array.isArray(pages)) &&
      Value.Check(treeMetadata, metadata)
    );
  }
  if (method === DaemonMethod.EVAL) {
    const evalParams = params as DaemonParams<typeof DaemonMethod.EVAL>;
    return (
      evalResult.Check(value) &&
      (evalParams.thread === undefined || value.thread === evalParams.thread) &&
      value.target === evalParams.target
    );
  }
  const device = "device" in params ? params.device : undefined;
  if (method === DaemonMethod.INPUT) {
    return (
      inputResult.Check(value) &&
      (device === undefined || value.deviceId === device) &&
      matchesReceipt(params as InputParams, value)
    );
  }
  if (!Value.Check(daemonContracts[method].result, value)) return false;
  if (device !== undefined && "deviceId" in value && value.deviceId !== device) return false;
  switch (method) {
    case DaemonMethod.CLI_HELLO:
      return "protocol" in params && "protocol" in value && value.protocol === params.protocol;
    case DaemonMethod.LOCATE:
      return (
        "ref" in params &&
        "ref" in value &&
        value.ref === `@${params.ref}` &&
        (value.location.kind === "uiKit" || isUiLocateResult(value.location))
      );
    case DaemonMethod.LOCK_RELEASE:
      return (
        ("force" in params && params.force === true) ||
        ("lock" in params && "lockId" in value && value.lockId === params.lock)
      );
    case DaemonMethod.APPS_LIST:
      return (
        device === undefined ||
        ("apps" in value &&
          Array.isArray(value.apps) &&
          value.apps.every((app) => app.deviceId === device))
      );
    default:
      return true;
  }
}

export function isEditorInput(input: InputParams): input is EditorInput {
  return (
    input.action === "type" ||
    input.action === "fill" ||
    (input.action === "key" && input.key === "action")
  );
}

export function matchesInputError(input: InputParams, data: unknown): data is InputErrorData {
  if (!checkSchema(InputErrorDataSchema, data)) return false;
  if (data.delivery === "not_sent") return true;
  return (
    isEditorInput(input) === (data.release === undefined) &&
    (data.completedTaps === undefined || input.action === "doubletap")
  );
}

export function inputReferences(input: InputParams) {
  const ref =
    "target" in input && input.target && input.target !== "center" && "ref" in input.target
      ? input.target.ref
      : undefined;
  const endRef = "end" in input && "ref" in input.end ? input.end.ref : undefined;
  return { ref, endRef };
}

export function gestureDurationMs(tracks: GestureTracks): number | undefined {
  let duration = 0;
  for (const track of tracks) {
    if (!track) return undefined;
    let previous = -1;
    for (const point of track) {
      if (!point || point[0] <= previous) return undefined;
      previous = point[0];
    }
    duration = Math.max(duration, previous);
  }
  return duration;
}

function matchesReceipt(input: InputParams, data: InputResult): boolean {
  const { ref, endRef } = inputReferences(input);
  const referenced = ref !== undefined || endRef !== undefined;
  if ((referenced || data.via === "sdk") && !data.ui) return false;
  if (isEditorInput(input) !== (data.via === "sdk")) return false;
  if (!referenced && input.app === undefined && data.via !== "sdk" && data.ui) return false;
  if (data.ui?.kind === "diff") {
    if (data.ui.baseSnapshotId === data.ui.snapshotId) return false;
    if ("text" in data.ui !== ((input.format ?? DEFAULT_INPUT_FORMAT) === "text")) return false;
  }
  if (data.ui?.kind === "diff" && "added" in data.ui) {
    const { added, changed, removed } = data.ui;
    const refs = [...Object.keys(added), ...Object.keys(changed), ...removed];
    if (new Set(refs).size !== refs.length) return false;
    const deleted = new Set(removed);
    const parents = new Map<string, string>();
    for (const ref of refs) {
      if (!Number.isSafeInteger(Number(ref.slice(1)))) return false;
      const fields = added[ref] ?? changed[ref];
      if (fields && !validDiffFields(fields)) return false;
      if (typeof fields?.parent === "string") {
        if (deleted.has(fields.parent)) return false;
        parents.set(ref, fields.parent);
      }
    }
    const visited = new Map<string, string>();
    for (const start of parents.keys()) {
      let ref: string | undefined = start;
      while (ref && !visited.has(ref)) {
        visited.set(ref, start);
        ref = parents.get(ref);
      }
      if (ref && visited.get(ref) === start) return false;
    }
  }
  if (input.action === "key") return "key" in data && data.key === input.key;
  if (input.action === "type" || input.action === "fill")
    return "action" in data && data.action === input.action;
  if (input.action === "gesture")
    return (
      "action" in data &&
      data.action === input.action &&
      (input.endAction !== "cancel" || data.via === "adb" || data.via === "dtuhid") &&
      data.deviceId.length > 0 &&
      data.target === (ref === undefined ? undefined : `@${ref}`) &&
      data.plannedDurationMs === gestureDurationMs(input.tracks) &&
      data.actualDurationMs >= data.plannedDurationMs
    );
  if ("key" in data || "action" in data) return false;
  const moving = input.action === "swipe" || input.action === "drag";
  if (moving !== (data.end !== undefined)) return false;
  return (
    ("target" in data ? data.target : undefined) === (ref === undefined ? undefined : `@${ref}`) &&
    ("endTarget" in data ? data.endTarget : undefined) ===
      (endRef === undefined ? undefined : `@${endRef}`)
  );
}

const rpcMessage = compileMessage(RpcMessageSchema);

export function isRpcMessage(value: unknown): value is RpcMessage {
  return rpcMessage.Check(value);
}

export function isSessionHelloParams(value: unknown): value is SessionHelloParams {
  return Value.Check(SessionHelloParamsSchema, value);
}

export function isPageContentNode(node: RawNode): boolean {
  const { state } = node;
  const gesture = node.gesture;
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
