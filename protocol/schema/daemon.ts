import { type Static, Type } from "@sinclair/typebox";
import { PlatformSchema, ScreenInfoSchema } from "./common.ts";
import { RawNodeSchema } from "./ui.ts";

/**
 * CLI ↔ `mused` contract. Only TypeScript speaks it, so these schemas are not fed to codegen.
 */
export const DaemonMethod = {
  CLI_HELLO: "cli.hello",
  DAEMON_STATUS: "daemon.status",
  DAEMON_STOP: "daemon.stop",
  DEVICES_LIST: "devices.list",
  APPS_LIST: "apps.list",
  LOCK_ACQUIRE: "lock.acquire",
  LOCK_RELEASE: "lock.release",
  LOCK_LIST: "lock.list",
  TREE_GET: "tree.get",
} as const;
export type DaemonMethodName = (typeof DaemonMethod)[keyof typeof DaemonMethod];

const strict = { additionalProperties: false } as const;

export const EmptyParamsSchema = Type.Object({}, { $id: "EmptyParams", ...strict });
export type EmptyParams = Static<typeof EmptyParamsSchema>;

export const CliHelloParamsSchema = Type.Object(
  { protocol: Type.Integer() },
  { $id: "CliHelloParams", ...strict },
);
export type CliHelloParams = Static<typeof CliHelloParamsSchema>;

export const CliHelloResultSchema = Type.Object(
  { protocol: Type.Integer(), daemonVersion: Type.String() },
  { $id: "CliHelloResult", ...strict },
);
export type CliHelloResult = Static<typeof CliHelloResultSchema>;

export const DaemonStatusResultSchema = Type.Object(
  {
    running: Type.Literal(true),
    version: Type.String(),
    protocol: Type.Integer(),
    pid: Type.Integer(),
    uptimeMs: Type.Integer(),
    devices: Type.Integer(),
    apps: Type.Integer(),
    locks: Type.Integer(),
  },
  { $id: "DaemonStatusResult", ...strict },
);
export type DaemonStatusResult = Static<typeof DaemonStatusResultSchema>;

export const DaemonStopResultSchema = Type.Object(
  { stopping: Type.Boolean() },
  { $id: "DaemonStopResult", ...strict },
);
export type DaemonStopResult = Static<typeof DaemonStopResultSchema>;

export const DeviceStateSchema = Type.Union(
  [Type.Literal("online"), Type.Literal("offline"), Type.Literal("unauthorized")],
  { $id: "DeviceState" },
);
export type DeviceState = Static<typeof DeviceStateSchema>;

export const LockViewSchema = Type.Object(
  {
    lockId: Type.String(),
    deviceId: Type.String(),
    note: Type.String(),
    since: Type.String(),
    expiresIn: Type.String(),
  },
  { $id: "LockView", ...strict },
);
export type LockView = Static<typeof LockViewSchema>;

export const DeviceViewSchema = Type.Object(
  {
    id: Type.String(),
    platform: PlatformSchema,
    model: Type.String(),
    osVersion: Type.String(),
    state: DeviceStateSchema,
    lock: Type.Union([LockViewSchema, Type.Null()]),
  },
  { $id: "DeviceView", ...strict },
);
export type DeviceView = Static<typeof DeviceViewSchema>;

export const DevicesListResultSchema = Type.Object(
  { devices: Type.Array(DeviceViewSchema) },
  { $id: "DevicesListResult", ...strict },
);
export type DevicesListResult = Static<typeof DevicesListResultSchema>;

export const AppsListParamsSchema = Type.Object(
  { device: Type.Optional(Type.String()) },
  { $id: "AppsListParams", ...strict },
);
export type AppsListParams = Static<typeof AppsListParamsSchema>;

export const AppViewSchema = Type.Object(
  {
    target: Type.String(),
    deviceId: Type.String(),
    appId: Type.String(),
    name: Type.String(),
    version: Type.String(),
    pid: Type.Integer(),
    platform: PlatformSchema,
    modules: Type.Array(Type.String()),
  },
  { $id: "AppView", ...strict },
);
export type AppView = Static<typeof AppViewSchema>;

export const AppsListResultSchema = Type.Object(
  { apps: Type.Array(AppViewSchema) },
  { $id: "AppsListResult", ...strict },
);
export type AppsListResult = Static<typeof AppsListResultSchema>;

export const LockAcquireParamsSchema = Type.Object(
  {
    device: Type.Optional(Type.String()),
    ttl: Type.Optional(Type.String()),
    note: Type.Optional(Type.String()),
  },
  { $id: "LockAcquireParams", ...strict },
);
export type LockAcquireParams = Static<typeof LockAcquireParamsSchema>;

export const LockReleaseParamsSchema = Type.Object(
  {
    lock: Type.Optional(Type.String()),
    device: Type.Optional(Type.String()),
    force: Type.Optional(Type.Boolean()),
  },
  { $id: "LockReleaseParams", ...strict },
);
export type LockReleaseParams = Static<typeof LockReleaseParamsSchema>;

export const LockReleaseResultSchema = Type.Object(
  { released: Type.Boolean(), deviceId: Type.String(), lockId: Type.String() },
  { $id: "LockReleaseResult", ...strict },
);
export type LockReleaseResult = Static<typeof LockReleaseResultSchema>;

export const LockListResultSchema = Type.Object(
  { locks: Type.Array(LockViewSchema) },
  { $id: "LockListResult", ...strict },
);
export type LockListResult = Static<typeof LockListResultSchema>;

export const TreeFormatSchema = Type.Union([Type.Literal("yaml"), Type.Literal("json")], {
  $id: "TreeFormat",
});
export type TreeFormat = Static<typeof TreeFormatSchema>;

export const TreeGetParamsSchema = Type.Object(
  {
    lock: Type.Optional(Type.String()),
    device: Type.Optional(Type.String()),
    app: Type.Optional(Type.String()),
    rootId: Type.Optional(Type.Integer({ minimum: 1 })),
    full: Type.Optional(Type.Boolean()),
    depth: Type.Optional(Type.Integer({ minimum: 1 })),
    format: Type.Optional(TreeFormatSchema),
  },
  { $id: "TreeGetParams", ...strict },
);
export type TreeGetParams = Static<typeof TreeGetParamsSchema>;

export const TreeGetYamlResultSchema = Type.Object(
  {
    snapshotId: Type.String(),
    yaml: Type.String(),
    truncated: Type.Optional(Type.Boolean()),
  },
  { $id: "TreeGetYamlResult", ...strict },
);
export type TreeGetYamlResult = Static<typeof TreeGetYamlResultSchema>;

export const TreeGetJsonResultSchema = Type.Object(
  {
    snapshotId: Type.String(),
    screen: ScreenInfoSchema,
    tree: Type.Array(RawNodeSchema),
    truncated: Type.Optional(Type.Boolean()),
  },
  { $id: "TreeGetJsonResult", ...strict },
);
export type TreeGetJsonResult = Static<typeof TreeGetJsonResultSchema>;
