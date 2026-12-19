import type { TSchema } from "@sinclair/typebox";
import {
  ErrorCodeSchema,
  PlatformSchema,
  PointSchema,
  RectSchema,
  ScreenInfoSchema,
  ScreenUnitSchema,
} from "./common.ts";
import {
  RpcCancelSchema,
  RpcErrorResponseSchema,
  RpcErrorSchema,
  RpcEventSchema,
  RpcMessageSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RpcSuccessResponseSchema,
} from "./rpc.ts";
import {
  AppInfoSchema,
  DeviceInfoSchema,
  ModuleDescriptorSchema,
  PingParamsSchema,
  PongParamsSchema,
  SdkInfoSchema,
  SessionForegroundParamsSchema,
  SessionHelloParamsSchema,
  SessionKeyboardParamsSchema,
  SessionRejectParamsSchema,
  SessionWelcomeParamsSchema,
} from "./session.ts";
import {
  ActionParamsSchema,
  ComposeCallSiteSchema,
  DragActionParamsSchema,
  DragAxisSchema,
  HitPathElementSchema,
  HitPathSchema,
  LongClickActionParamsSchema,
  LongPressDragActionParamsSchema,
  NodeActionKindSchema,
  NodeStateSchema,
  NodeVisibilityBlockedSchema,
  NodeVisibilityHiddenSchema,
  NodeVisibilityOffscreenSchema,
  NodeVisibilitySchema,
  OffscreenDirectionSchema,
  PageNodeSchema,
  RawNodeSchema,
  SwipeActionParamsSchema,
  SwipeDirectionSchema,
  TouchGeometrySchema,
  TouchWindowSchema,
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
  UiLocateParamsSchema,
  UiLocateResultSchema,
  XmlSourceOriginSchema,
} from "./ui.ts";

export * from "./common.ts";
export * from "./daemon.ts";
export * from "./methods.ts";
export * from "./rpc.ts";
export * from "./session.ts";
export * from "./ui.ts";

/**
 * Ordered list of all protocol schemas exported to codegen.
 * Dependencies appear before types that reference them where helpful,
 * though generated Kotlin/Swift files allow arbitrary forward references.
 */
export const PROTOCOL_SCHEMAS: readonly TSchema[] = [
  // Common
  ErrorCodeSchema,
  PlatformSchema,
  ScreenUnitSchema,
  PointSchema,
  RectSchema,
  ScreenInfoSchema,
  // RPC
  RpcErrorSchema,
  RpcRequestSchema,
  RpcSuccessResponseSchema,
  RpcErrorResponseSchema,
  RpcResponseSchema,
  RpcCancelSchema,
  RpcEventSchema,
  RpcMessageSchema,
  // Session
  SdkInfoSchema,
  AppInfoSchema,
  DeviceInfoSchema,
  ModuleDescriptorSchema,
  SessionForegroundParamsSchema,
  SessionHelloParamsSchema,
  SessionKeyboardParamsSchema,
  SessionWelcomeParamsSchema,
  SessionRejectParamsSchema,
  PingParamsSchema,
  PongParamsSchema,
  // UI
  ComposeCallSiteSchema,
  UiLocateParamsSchema,
  XmlSourceOriginSchema,
  ...UiLocateResultSchema.anyOf,
  UiLocateResultSchema,
  NodeActionKindSchema,
  OffscreenDirectionSchema,
  SwipeDirectionSchema,
  DragAxisSchema,
  LongClickActionParamsSchema,
  DragActionParamsSchema,
  LongPressDragActionParamsSchema,
  SwipeActionParamsSchema,
  ActionParamsSchema,
  NodeStateSchema,
  NodeVisibilityHiddenSchema,
  NodeVisibilityOffscreenSchema,
  NodeVisibilityBlockedSchema,
  NodeVisibilitySchema,
  ...HitPathElementSchema.anyOf,
  HitPathElementSchema,
  HitPathSchema,
  TouchGeometrySchema,
  TouchWindowSchema,
  RawNodeSchema,
  PageNodeSchema,
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
];
