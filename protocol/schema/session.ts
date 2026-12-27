import { type Static, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, PlatformSchema, RectSchema, ScreenInfoSchema } from "./common.ts";
import { strictObject } from "./objects.ts";

export const SdkInfoSchema = strictObject("SdkInfo", {
  version: Type.String(),
  platform: PlatformSchema,
});
export type SdkInfo = Static<typeof SdkInfoSchema>;

export const AppInfoSchema = strictObject("AppInfo", {
  id: Type.String(),
  name: Type.String(),
  version: Type.String(),
  pid: Type.Integer(),
});
export type AppInfo = Static<typeof AppInfoSchema>;

export const DeviceInfoSchema = strictObject("DeviceInfo", {
  osVersion: Type.String(),
  model: Type.String(),
  simulatorUdid: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});
export type DeviceInfo = Static<typeof DeviceInfoSchema>;

export const ModuleDescriptorSchema = strictObject("ModuleDescriptor", {
  name: Type.String(),
  version: Type.Integer(),
  methods: Type.Array(Type.String()),
});
export type ModuleDescriptor = Static<typeof ModuleDescriptorSchema>;

// Only for diagnosing rejected peers. Session admission requires the complete hello.
export const SessionIdentitySchema = Type.Object({
  protocol: Type.Integer(),
  sdk: Type.Object({ platform: PlatformSchema }),
  app: Type.Object({ id: Type.String(), pid: Type.Integer() }),
  device: Type.Object({ simulatorUdid: DeviceInfoSchema.properties.simulatorUdid }),
});
export type SessionIdentity = Static<typeof SessionIdentitySchema>;

export const SessionHelloParamsSchema = strictObject("SessionHelloParams", {
  protocol: Type.Integer(),
  sdk: SdkInfoSchema,
  app: AppInfoSchema,
  device: DeviceInfoSchema,
  screen: ScreenInfoSchema,
  modules: Type.Array(ModuleDescriptorSchema),
  foreground: Type.Boolean(),
});
export type SessionHelloParams = Static<typeof SessionHelloParamsSchema>;

export const SessionWelcomeParamsSchema = strictObject("SessionWelcomeParams", {
  protocol: Type.Integer(),
  daemonVersion: Type.String(),
  sessionId: Type.String(),
});
export type SessionWelcomeParams = Static<typeof SessionWelcomeParamsSchema>;

export const SessionRejectParamsSchema = strictObject("SessionRejectParams", {
  code: ErrorCodeSchema,
  message: Type.String(),
  expectedProtocol: Type.Optional(Type.Integer()),
});
export type SessionRejectParams = Static<typeof SessionRejectParamsSchema>;

export const PingParamsSchema = strictObject("PingParams", {
  ts: Type.Integer({ format: "int64" }),
});
export type PingParams = Static<typeof PingParamsSchema>;

export const PongParamsSchema = strictObject("PongParams", {
  ts: Type.Integer({ format: "int64" }),
});
export type PongParams = Static<typeof PongParamsSchema>;

export const SessionForegroundParamsSchema = strictObject("SessionForegroundParams", {
  foreground: Type.Boolean(),
});
export type SessionForegroundParams = Static<typeof SessionForegroundParamsSchema>;

export const SessionKeyboardParamsSchema = strictObject("SessionKeyboardParams", {
  screen: ScreenInfoSchema,
  frame: Type.Optional(RectSchema),
});
export type SessionKeyboardParams = Static<typeof SessionKeyboardParamsSchema>;
