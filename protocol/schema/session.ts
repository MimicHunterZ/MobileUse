import { type Static, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, PlatformSchema, RectSchema, ScreenInfoSchema } from "./common.ts";

export const SdkInfoSchema = Type.Object(
  {
    version: Type.String(),
    platform: PlatformSchema,
  },
  { $id: "SdkInfo", additionalProperties: false },
);
export type SdkInfo = Static<typeof SdkInfoSchema>;

export const AppInfoSchema = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
    version: Type.String(),
    pid: Type.Integer(),
  },
  { $id: "AppInfo", additionalProperties: false },
);
export type AppInfo = Static<typeof AppInfoSchema>;

export const DeviceInfoSchema = Type.Object(
  {
    osVersion: Type.String(),
    model: Type.String(),
    simulatorUdid: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  },
  { $id: "DeviceInfo", additionalProperties: false },
);
export type DeviceInfo = Static<typeof DeviceInfoSchema>;

export const ModuleDescriptorSchema = Type.Object(
  {
    name: Type.String(),
    version: Type.Integer(),
    methods: Type.Array(Type.String()),
  },
  { $id: "ModuleDescriptor", additionalProperties: false },
);
export type ModuleDescriptor = Static<typeof ModuleDescriptorSchema>;

// Only for diagnosing rejected peers. Session admission requires the complete hello.
export const SessionIdentitySchema = Type.Object({
  protocol: Type.Integer(),
  sdk: Type.Object({ platform: PlatformSchema }),
  app: Type.Object({ id: Type.String(), pid: Type.Integer() }),
  device: Type.Object({ simulatorUdid: DeviceInfoSchema.properties.simulatorUdid }),
});
export type SessionIdentity = Static<typeof SessionIdentitySchema>;

export const SessionHelloParamsSchema = Type.Object(
  {
    protocol: Type.Integer(),
    sdk: SdkInfoSchema,
    app: AppInfoSchema,
    device: DeviceInfoSchema,
    screen: ScreenInfoSchema,
    modules: Type.Array(ModuleDescriptorSchema),
    foreground: Type.Boolean(),
  },
  { $id: "SessionHelloParams", additionalProperties: false },
);
export type SessionHelloParams = Static<typeof SessionHelloParamsSchema>;

export const SessionWelcomeParamsSchema = Type.Object(
  {
    protocol: Type.Integer(),
    daemonVersion: Type.String(),
    sessionId: Type.String(),
  },
  { $id: "SessionWelcomeParams", additionalProperties: false },
);
export type SessionWelcomeParams = Static<typeof SessionWelcomeParamsSchema>;

export const SessionRejectParamsSchema = Type.Object(
  {
    code: ErrorCodeSchema,
    message: Type.String(),
    expectedProtocol: Type.Optional(Type.Integer()),
  },
  { $id: "SessionRejectParams", additionalProperties: false },
);
export type SessionRejectParams = Static<typeof SessionRejectParamsSchema>;

export const PingParamsSchema = Type.Object(
  {
    ts: Type.Integer({ format: "int64" }),
  },
  { $id: "PingParams", additionalProperties: false },
);
export type PingParams = Static<typeof PingParamsSchema>;

export const PongParamsSchema = Type.Object(
  {
    ts: Type.Integer({ format: "int64" }),
  },
  { $id: "PongParams", additionalProperties: false },
);
export type PongParams = Static<typeof PongParamsSchema>;

export const SessionForegroundParamsSchema = Type.Object(
  { foreground: Type.Boolean() },
  { $id: "SessionForegroundParams", additionalProperties: false },
);
export type SessionForegroundParams = Static<typeof SessionForegroundParamsSchema>;

export const SessionKeyboardParamsSchema = Type.Object(
  {
    screen: ScreenInfoSchema,
    frame: Type.Optional(RectSchema),
  },
  { $id: "SessionKeyboardParams", additionalProperties: false },
);
export type SessionKeyboardParams = Static<typeof SessionKeyboardParamsSchema>;
