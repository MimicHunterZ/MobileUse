import { KindGuard, type TSchema } from "@sinclair/typebox";
import * as common from "./common.ts";
import * as runtime from "./eval.ts";
import * as input from "./input.ts";
import { FLUTTER_EVAL_OPERATIONS, SDK_MODULES } from "./methods.ts";
import * as rpc from "./rpc.ts";
import * as session from "./session.ts";
import * as ui from "./ui.ts";

export * from "./common.ts";
export * from "./daemon.ts";
export * from "./eval.ts";
export * from "./input.ts";
export * from "./logs.ts";
export * from "./methods.ts";
export * from "./rpc.ts";
export * from "./session.ts";
export * from "./ui.ts";

const flutterEvalSchemas = new Set(
  Object.values(FLUTTER_EVAL_OPERATIONS).flatMap(({ params, result }) => [params, result]),
);

if (!KindGuard.IsUnion(ui.GestureTreeSchema)) throw new Error("Expected GestureTree to be a union");

/**
 * Ordered list of all protocol schemas exported to codegen.
 * Dependencies appear before types that reference them where helpful,
 * though generated Kotlin/Swift files allow arbitrary forward references.
 */
export const PROTOCOL_SCHEMAS: readonly TSchema[] = [
  // Common
  common.ErrorCodeSchema,
  common.PlatformSchema,
  common.ScreenUnitSchema,
  common.PointSchema,
  common.RectSchema,
  common.ScreenInfoSchema,
  // RPC
  rpc.RpcErrorSchema,
  rpc.RpcRequestSchema,
  rpc.RpcSuccessResponseSchema,
  rpc.RpcErrorResponseSchema,
  rpc.RpcResponseSchema,
  rpc.RpcCancelSchema,
  rpc.RpcEventSchema,
  rpc.RpcMessageSchema,
  // Session
  session.SdkInfoSchema,
  session.AppInfoSchema,
  session.DeviceInfoSchema,
  session.ModuleDescriptorSchema,
  session.SessionForegroundParamsSchema,
  session.SessionHelloParamsSchema,
  session.SessionKeyboardParamsSchema,
  session.SessionWelcomeParamsSchema,
  session.SessionRejectParamsSchema,
  session.PingParamsSchema,
  session.PongParamsSchema,
  // Runtime
  runtime.EvalThreadSchema,
  ...runtime.EvalTargetSchema.anyOf,
  runtime.EvalTargetSchema,
  runtime.AndroidEvalParamsSchema,
  runtime.IosEvalResolveParamsSchema,
  runtime.IosEvalResolveResultSchema,
  runtime.IosEvalExecuteParamsSchema,
  runtime.FlutterEvalResolveRpcParamsSchema,
  ...flutterEvalSchemas,
  runtime.EvalHandleSchema,
  runtime.EvalValueSummarySchema,
  runtime.EvalValueSchema,
  runtime.EvalExecutionSchema,
  runtime.EvalErrorDataSchema,
  // Input
  input.InputTypeParamsSchema,
  input.InputFillParamsSchema,
  input.InputPerformEditorActionParamsSchema,
  input.InputEditResultSchema,
  input.InputEditFailureSchema,
  input.InputEditErrorDataSchema,
  // UI
  ui.ComposeCallSiteSchema,
  ui.FlutterCallSiteSchema,
  ui.FlutterElementTableSchema,
  ui.FlutterSourceSiteSchema,
  ui.FlutterSourceTableSchema,
  ui.SwiftUICallSiteSchema,
  ui.UiLocateParamsSchema,
  ui.XmlSourceOriginSchema,
  ...ui.UiLocateResultSchema.anyOf,
  ui.UiLocateResultSchema,
  ui.NodeActionKindSchema,
  ui.OffscreenDirectionSchema,
  ui.SwipeDirectionSchema,
  ui.DragAxisSchema,
  ui.LongClickActionParamsSchema,
  ui.DragActionParamsSchema,
  ui.LongPressDragActionParamsSchema,
  ui.SwipeActionParamsSchema,
  ui.ActionParamsSchema,
  ui.NodeStateSchema,
  ui.NodeVisibilityHiddenSchema,
  ui.NodeVisibilityOffscreenSchema,
  ui.NodeVisibilityBlockedSchema,
  ui.NodeVisibilitySchema,
  ...ui.HitPathElementSchema.anyOf,
  ui.HitPathElementSchema,
  ui.HitPathSchema,
  ui.TouchGeometrySchema,
  ui.TouchWindowSchema,
  ui.FlutterNodeInfoSchema,
  ui.IosNodeInfoSchema,
  ...ui.GestureTreeSchema.anyOf,
  ui.GestureTreeSchema,
  ui.GesturePrioritySchema,
  ui.GestureBindingSchema,
  ui.OcclusionCoverageSchema,
  ui.OcclusionSourceSchema,
  ui.OcclusionBlockerSchema,
  ui.OcclusionSchema,
  ui.RawNodeSchema,
  ui.PageNodeSchema,
  ui.UiGetTreeParamsSchema,
  ui.UiGetTreeResultSchema,
];

export const SDK_RESPONSE_SCHEMAS: readonly TSchema[] = Array.from(
  new Set(SDK_MODULES.flatMap((mod) => mod.methods.map((method) => method.result))),
);

export const SDK_OUTBOUND_EVENTS = {
  SESSION_HELLO: session.SessionHelloParamsSchema,
  SESSION_FOREGROUND: session.SessionForegroundParamsSchema,
  SESSION_KEYBOARD: session.SessionKeyboardParamsSchema,
  PONG: session.PongParamsSchema,
} as const;

export const FLUTTER_CHANNEL_SCHEMAS = [
  common.ErrorCodeSchema,
  common.RectSchema,
  ui.NodeActionKindSchema,
  ui.NodeStateSchema,
  ui.OffscreenDirectionSchema,
  ui.NodeVisibilityHiddenSchema,
  ui.NodeVisibilityOffscreenSchema,
  ui.NodeVisibilityBlockedSchema,
  ui.NodeVisibilitySchema,
  ui.FlutterNodeInfoSchema,
  ui.TouchGeometrySchema,
  ui.FlutterElementTableSchema,
  ui.FlutterSourceSiteSchema,
  ui.FlutterSourceTableSchema,
  ui.FlutterSnapshotNodeSchema,
  ui.FlutterSnapshotSchema,
  ...runtime.EvalTargetSchema.anyOf,
  runtime.EvalTargetSchema,
  ...flutterEvalSchemas,
  runtime.FlutterEvalExtensionParamsSchema,
  runtime.FlutterEvalExtensionErrorSchema,
  runtime.EvalHandleSchema,
  runtime.EvalValueSummarySchema,
  runtime.EvalValueSchema,
];
