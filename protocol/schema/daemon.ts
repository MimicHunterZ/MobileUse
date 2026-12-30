import {
  KindGuard,
  OptionalKind,
  type Static,
  type TNever,
  type TSchema,
  type TUnsafe,
  Type,
} from "@sinclair/typebox";
import { ErrorCodeSchema, type JsonValue, PlatformSchema, ScreenInfoSchema } from "./common.ts";
import {
  EvalRuntimeSchema,
  EvalThreadSchema,
  EvalValueSchema,
  ObjectHandleSchema,
} from "./eval.ts";
import { InputFillParamsSchema, InputTypeParamsSchema } from "./input.ts";
import { LogsParamsSchema } from "./logs.ts";
import { strict, strictObject } from "./objects.ts";
import {
  type PageNode,
  PageNodeSchema,
  type RawNode,
  RawNodeSchema,
  sharedLocationSchemas,
} from "./ui.ts";

/**
 * CLI ↔ `mobileuse-daemon` contract. Only TypeScript speaks it, so these schemas are not fed to codegen.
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
  FIND: "find",
  LOCATE: "locate",
  INPUT: "input",
  EVAL: "eval",
  LOGS: "logs",
} as const;
export type DaemonMethodName = (typeof DaemonMethod)[keyof typeof DaemonMethod];

export const EmptyParamsSchema = strictObject<Record<string, TNever>>("EmptyParams", {});
export type EmptyParams = Static<typeof EmptyParamsSchema>;

export const CliHelloParamsSchema = strictObject("CliHelloParams", { protocol: Type.Integer() });
export type CliHelloParams = Static<typeof CliHelloParamsSchema>;

export const CliHelloResultSchema = strictObject("CliHelloResult", {
  protocol: Type.Integer(),
  daemonVersion: Type.String(),
});
export type CliHelloResult = Static<typeof CliHelloResultSchema>;

export const DaemonStatusResultSchema = strictObject("DaemonStatusResult", {
  running: Type.Literal(true),
  version: Type.String(),
  protocol: Type.Integer(),
  pid: Type.Integer(),
  uptimeMs: Type.Integer(),
  devices: Type.Integer(),
  apps: Type.Integer(),
  locks: Type.Integer(),
});
export type DaemonStatusResult = Static<typeof DaemonStatusResultSchema>;

export const DaemonStopResultSchema = strictObject("DaemonStopResult", {
  stopping: Type.Boolean(),
});
export type DaemonStopResult = Static<typeof DaemonStopResultSchema>;

export const DeviceStateSchema = Type.Union(
  [Type.Literal("online"), Type.Literal("offline"), Type.Literal("unauthorized")],
  { $id: "DeviceState" },
);
export type DeviceState = Static<typeof DeviceStateSchema>;

export const LockViewSchema = strictObject("LockView", {
  lockId: Type.String(),
  deviceId: Type.String(),
  note: Type.String(),
  since: Type.String(),
  expiresIn: Type.String(),
});
export type LockView = Static<typeof LockViewSchema>;

export const DeviceViewSchema = strictObject("DeviceView", {
  id: Type.String(),
  platform: PlatformSchema,
  model: Type.String(),
  osVersion: Type.String(),
  state: DeviceStateSchema,
  lock: Type.Union([LockViewSchema, Type.Null()]),
});
export type DeviceView = Static<typeof DeviceViewSchema>;

export const DevicesListResultSchema = strictObject("DevicesListResult", {
  devices: Type.Array(DeviceViewSchema),
});
export type DevicesListResult = Static<typeof DevicesListResultSchema>;

export const AppsListParamsSchema = strictObject("AppsListParams", {
  device: Type.Optional(Type.String()),
});
export type AppsListParams = Static<typeof AppsListParamsSchema>;

export const AppViewSchema = strictObject("AppView", {
  target: Type.String(),
  deviceId: Type.String(),
  appId: Type.String(),
  name: Type.String(),
  version: Type.String(),
  pid: Type.Integer(),
  platform: PlatformSchema,
  modules: Type.Array(Type.String()),
  foreground: Type.Boolean(),
});
export type AppView = Static<typeof AppViewSchema>;

const AppProtocolMismatchSchema = Type.Object(
  {
    deviceId: Type.String(),
    appId: Type.String(),
    pid: Type.Integer(),
    sdkProtocol: Type.Integer(),
    mobileuseDaemonProtocol: Type.Integer(),
    message: Type.String(),
  },
  strict,
);
export type AppProtocolMismatch = Static<typeof AppProtocolMismatchSchema>;

export const AppsListResultSchema = strictObject("AppsListResult", {
  apps: Type.Array(AppViewSchema),
  protocolMismatches: Type.Optional(Type.Array(AppProtocolMismatchSchema)),
});
export type AppsListResult = Static<typeof AppsListResultSchema>;

export const LockAcquireParamsSchema = strictObject("LockAcquireParams", {
  device: Type.Optional(Type.String()),
  ttl: Type.Optional(Type.String()),
  note: Type.Optional(Type.String()),
});
export type LockAcquireParams = Static<typeof LockAcquireParamsSchema>;

export const LockReleaseParamsSchema = strictObject("LockReleaseParams", {
  lock: Type.Optional(Type.String()),
  device: Type.Optional(Type.String()),
  force: Type.Optional(Type.Boolean()),
});
export type LockReleaseParams = Static<typeof LockReleaseParamsSchema>;

export const LockReleaseResultSchema = strictObject("LockReleaseResult", {
  released: Type.Boolean(),
  deviceId: Type.String(),
  lockId: Type.String(),
});
export type LockReleaseResult = Static<typeof LockReleaseResultSchema>;

export const LockListResultSchema = strictObject("LockListResult", {
  locks: Type.Array(LockViewSchema),
});
export type LockListResult = Static<typeof LockListResultSchema>;

export const TreeFormatSchema = Type.Union(
  [Type.Literal("yaml"), Type.Literal("json"), Type.Literal("text")],
  {
    $id: "TreeFormat",
  },
);
export type TreeFormat = Static<typeof TreeFormatSchema>;
export const DEFAULT_TREE_FORMAT = "text" satisfies TreeFormat;

export const TreeGetParamsSchema = strictObject("TreeGetParams", {
  lock: Type.Optional(Type.String()),
  device: Type.Optional(Type.String()),
  app: Type.Optional(Type.String()),
  rootId: Type.Optional(Type.Integer({ minimum: 1 })),
  full: Type.Optional(Type.Boolean()),
  depth: Type.Optional(Type.Integer({ minimum: 1 })),
  format: Type.Optional(TreeFormatSchema),
});
export type TreeGetParams = Static<typeof TreeGetParamsSchema>;

export const TreeGetYamlResultSchema = strictObject("TreeGetYamlResult", {
  snapshotId: Type.String(),
  snapshotPath: Type.String(),
  yaml: Type.String(),
  truncated: Type.Optional(Type.Boolean()),
});
export type TreeGetYamlResult = Static<typeof TreeGetYamlResultSchema>;

export const TreeGetTextResultSchema = strictObject("TreeGetTextResult", {
  snapshotId: Type.String(),
  snapshotPath: Type.String(),
  text: Type.String(),
  truncated: Type.Optional(Type.Boolean()),
});
export type TreeGetTextResult = Static<typeof TreeGetTextResultSchema>;

/** Non-zero fold/omit counts of one displayed node, mirroring the `+N ...` markers of the YAML view. */
export const TreeCountersSchema = strictObject("TreeCounters", {
  folded: Type.Optional(Type.Integer()),
  hidden: Type.Optional(Type.Integer()),
  below: Type.Optional(Type.Integer()),
  above: Type.Optional(Type.Integer()),
  left: Type.Optional(Type.Integer()),
  right: Type.Optional(Type.Integer()),
  offscreen: Type.Optional(Type.Integer()),
  deeper: Type.Optional(Type.Integer()),
  nodes: Type.Optional(Type.Integer()),
});
export type TreeCounters = Static<typeof TreeCountersSchema>;

export const TreeGetJsonResultSchema = strictObject("TreeGetJsonResult", {
  snapshotId: Type.String(),
  snapshotPath: Type.String(),
  screen: ScreenInfoSchema,
  pages: Type.Optional(Type.Array(PageNodeSchema as TUnsafe<PageNode>)),
  tree: Type.Array(RawNodeSchema as TUnsafe<RawNode>),
  /** Keyed by ref (`"@12"`); only nodes with at least one non-zero counter appear. */
  counters: Type.Optional(Type.Record(Type.String(), TreeCountersSchema)),
  truncated: Type.Optional(Type.Boolean()),
});
export type TreeGetJsonResult = Static<typeof TreeGetJsonResultSchema>;

const evalTarget = Type.Union([Type.String({ pattern: "^@[1-9][0-9]*$" }), ObjectHandleSchema]);
export const EvalParamsSchema = strictObject("EvalParams", {
  lock: Type.Optional(Type.String()),
  device: Type.Optional(Type.String()),
  app: Type.Optional(Type.String()),
  target: Type.Optional(evalTarget),
  runtime: Type.Optional(EvalRuntimeSchema),
  library: Type.Optional(Type.String({ minLength: 1 })),
  thread: Type.Optional(EvalThreadSchema),
  file: Type.Optional(Type.String({ minLength: 1 })),
  code: Type.String({ minLength: 1 }),
  deadlineMs: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
});
export type EvalParams = Static<typeof EvalParamsSchema>;
export const EvalResultSchema = strictObject("EvalResult", {
  target: Type.Optional(evalTarget),
  thread: EvalThreadSchema,
  value: EvalValueSchema.properties.value,
});
export type EvalResult = Static<typeof EvalResultSchema>;

export const LocateParamsSchema = strictObject("LocateParams", {
  lock: Type.Optional(Type.String()),
  device: Type.Optional(Type.String()),
  app: Type.Optional(Type.String()),
  ref: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
});
export type LocateParams = Static<typeof LocateParamsSchema>;
export const LocateResultSchema = strictObject("LocateResult", {
  ref: Type.String({ pattern: "^@[1-9][0-9]*$" }),
  location: Type.Union([
    ...sharedLocationSchemas,
    Type.Object(
      {
        kind: Type.Literal("uiKit"),
        resolution: Type.Literal("live"),
        calls: Type.Array(
          Type.Object(
            {
              sourcePath: Type.String({ minLength: 1 }),
              line: Type.Integer({ minimum: 1 }),
              symbol: Type.String({ minLength: 1 }),
            },
            strict,
          ),
          { minItems: 1 },
        ),
      },
      strict,
    ),
  ]),
});
export type LocateResult = Static<typeof LocateResultSchema>;

export const FindParamsSchema = strictObject("FindParams", {
  lock: Type.Optional(Type.String()),
  device: Type.Optional(Type.String()),
  app: Type.Optional(Type.String()),
  /** Matches text, hint, label and value; case-insensitive substring unless `exact`. */
  text: Type.Optional(Type.String({ minLength: 1 })),
  /** Simple or fully qualified class name, exact. */
  className: Type.Optional(Type.String({ minLength: 1 })),
  testId: Type.Optional(Type.String({ minLength: 1 })),
  exact: Type.Optional(Type.Boolean()),
});
export type FindParams = Static<typeof FindParamsSchema>;

export const FindMatchSchema = strictObject("FindMatch", {
  ref: Type.String(),
  className: Type.String(),
  text: Type.Optional(Type.String()),
  hint: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  value: Type.Optional(Type.String()),
  testId: Type.Optional(Type.String()),
  disabled: Type.Optional(Type.Literal(true)),
  actions: Type.Array(Type.String()),
  /** Same wording as the tree view, e.g. `offscreen(below)` or `blocked? by @47 (DecorView)`. */
  visibility: Type.Optional(Type.String()),
  parent: Type.Optional(Type.String()),
});
export type FindMatch = Static<typeof FindMatchSchema>;

export const FindResultSchema = strictObject("FindResult", {
  snapshotId: Type.Optional(Type.String()),
  snapshotPath: Type.String(),
  matches: Type.Array(FindMatchSchema),
});
export type FindResult = Static<typeof FindResultSchema>;

const pixel = Type.Number({ minimum: 0 });
const coordinate = Type.Object({ x: pixel, y: pixel }, strict);
const selector = Type.Optional(Type.String({ minLength: 1 }));

// Android input swipe and the simulator's poll timeout both take signed 32-bit milliseconds.
export const GestureDurationSchema = Type.Integer({ minimum: 1, maximum: 0x7fffffff });
const inputFormat = Type.Union([Type.Literal("text"), Type.Literal("json")]);
export const InputFormats = Object.freeze(inputFormat.anyOf.map((option) => option.const));
export const DEFAULT_INPUT_FORMAT = "text" satisfies Static<typeof inputFormat>;
const input = {
  format: Type.Optional(inputFormat),
  lock: selector,
  device: selector,
  app: selector,
  deadlineMs: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
};
export const DeviceKeySchema = Type.Union([
  Type.Literal("HOME"),
  Type.Literal("BACK"),
  Type.Literal("ENTER"),
  Type.Literal("DELETE"),
]);
export type DeviceKey = Static<typeof DeviceKeySchema>;

const inputRef = Type.Object(
  { ref: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) },
  strict,
);
const press = {
  ...input,
  target: Type.Union([coordinate, inputRef]),
};
const displacement = {
  direction: Type.Union([
    Type.Literal("up"),
    Type.Literal("down"),
    Type.Literal("left"),
    Type.Literal("right"),
  ]),
  distance: Type.Optional(
    Type.Union([
      Type.Number({ exclusiveMinimum: 0, exclusiveMaximum: 1 }),
      Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    ]),
  ),
};
export const GestureDirections = Object.freeze(
  displacement.direction.anyOf.map((option) => option.const),
);
export const GestureDelaySchema = Type.Integer({ minimum: 0, maximum: 0x7fffffff });
const drag = {
  ...press,
  action: Type.Literal("drag"),
  holdMs: GestureDelaySchema,
  durationMs: GestureDurationSchema,
  pauseMs: GestureDelaySchema,
};
const gestureEnd = Type.Union([Type.Literal("up"), Type.Literal("cancel")]);
export const GestureEndActions = Object.freeze(gestureEnd.anyOf.map((option) => option.const));
export const GestureTracksSchema = Type.Array(
  Type.Array(Type.Tuple([Type.Number({ minimum: 0 }), Type.Number(), Type.Number()]), {
    minItems: 2,
  }),
  { minItems: 1 },
);
export type GestureTracks = Static<typeof GestureTracksSchema>;

export const InputParamsSchema = Type.Union(
  [
    Type.Object({ ...input, action: Type.Literal("key"), key: DeviceKeySchema }, strict),
    Type.Object({ ...input, action: Type.Literal("key"), key: Type.Literal("action") }, strict),
    Type.Object(
      { ...input, action: Type.Literal("type"), ...InputTypeParamsSchema.properties },
      strict,
    ),
    Type.Object(
      { ...input, action: Type.Literal("fill"), ...InputFillParamsSchema.properties },
      strict,
    ),
    Type.Object(
      {
        ...input,
        action: Type.Literal("gesture"),
        target: Type.Optional(inputRef),
        tracks: GestureTracksSchema,
        endAction: Type.Optional(gestureEnd),
      },
      strict,
    ),
    Type.Object({ ...press, action: Type.Literal("tap") }, strict),
    Type.Object({ ...drag, end: press.target }, strict),
    Type.Object({ ...drag, ...displacement }, strict),
    Type.Object(
      { ...press, action: Type.Literal("doubletap"), intervalMs: GestureDurationSchema },
      strict,
    ),
    Type.Object(
      { ...press, action: Type.Literal("longpress"), durationMs: GestureDurationSchema },
      strict,
    ),
    Type.Object(
      {
        ...input,
        action: Type.Literal("swipe"),
        durationMs: GestureDurationSchema,
        target: Type.Union([press.target, Type.Literal("center")]),
        ...displacement,
      },
      strict,
    ),
    Type.Object(
      {
        ...input,
        action: Type.Literal("swipe"),
        durationMs: GestureDurationSchema,
        target: coordinate,
        end: coordinate,
      },
      strict,
    ),
  ],
  { $id: "InputParams" },
);
export type InputParams = Static<typeof InputParamsSchema>;
export type EditorInput = Extract<InputParams, { action: "type" | "fill" } | { key: "action" }>;

const reference = Type.String({ pattern: "^@[1-9][0-9]*$" });
const snapshotId = Type.String({ minLength: 1 });
const observation = { snapshotId, snapshotPath: Type.String({ minLength: 1 }) };
const position = {
  parent: Type.Union([reference, Type.Null()]),
  index: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
};
function flatFields(schema: TSchema) {
  if (!KindGuard.IsObject(schema)) throw new Error(`Expected object schema for ${schema.$id}`);
  const { id: _id, children: _children, ...fields } = schema.properties;
  return fields;
}
const nodeFields = flatFields(RawNodeSchema);
const pageFields = {
  ...flatFields(PageNodeSchema),
  rootId: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
};
const addedRow = Type.Union([
  Type.Object({ kind: Type.Literal("node"), ...position, ...nodeFields }, strict),
  Type.Object({ kind: Type.Literal("page"), ...position, ...pageFields }, strict),
]);
const changedRow = Type.Partial(
  Type.Object({
    ...Object.fromEntries(
      Object.entries({ ...nodeFields, ...pageFields }).map(([key, schema]) => [
        key,
        schema[OptionalKind] ? Type.Union([schema, Type.Null()]) : schema,
      ]),
    ),
    ...position,
    kind: Type.Union([Type.Literal("node"), Type.Literal("page")]),
  }),
  { minProperties: 1, ...strict },
);
type DiffFields = TUnsafe<Record<string, JsonValue> & Static<typeof changedRow>>;
const diff = { kind: Type.Literal("diff"), ...observation, baseSnapshotId: snapshotId };
export const InputUiSchema = Type.Union([
  Type.Object({ ...diff, text: Type.String({ minLength: 1 }) }, strict),
  Type.Object({ kind: Type.Literal("full"), ...observation, text: Type.String() }, strict),
  Type.Object(
    {
      ...diff,
      added: Type.Record(reference, addedRow as DiffFields, strict),
      changed: Type.Record(reference, changedRow as DiffFields, strict),
      removed: Type.Array(reference),
      screen: Type.Optional(ScreenInfoSchema),
    },
    strict,
  ),
  Type.Object(
    { kind: Type.Literal("unavailable"), code: ErrorCodeSchema, message: Type.String() },
    strict,
  ),
]);
export type InputUi = Static<typeof InputUiSchema>;

const receipt = {
  deviceId: Type.String(),
  via: Type.Union([Type.Literal("adb"), Type.Literal("indigo"), Type.Literal("dtuhid")]),
  delivery: Type.Literal("sent"),
  ui: Type.Optional(InputUiSchema),
};
const editorReceipt = { ...receipt, via: Type.Literal("sdk") };
const gestureReceipt = {
  ...receipt,
  point: coordinate,
  end: Type.Optional(coordinate),
};
export const InputResultSchema = Type.Union(
  [
    Type.Object({ ...editorReceipt, action: Type.Literal("type") }, strict),
    Type.Object({ ...editorReceipt, action: Type.Literal("fill") }, strict),
    Type.Object({ ...editorReceipt, key: Type.Literal("action") }, strict),
    Type.Object(
      {
        ...receipt,
        via: Type.Union([Type.Literal("adb"), Type.Literal("indigo")]),
        key: DeviceKeySchema,
      },
      strict,
    ),
    Type.Object(
      {
        ...receipt,
        action: Type.Literal("gesture"),
        target: Type.Optional(reference),
        release: Type.Literal("confirmed"),
        plannedDurationMs: Type.Number({ exclusiveMinimum: 0 }),
        actualDurationMs: Type.Number({ exclusiveMinimum: 0 }),
      },
      strict,
    ),
    Type.Object(gestureReceipt, strict),
    Type.Object(
      {
        ...gestureReceipt,
        target: reference,
      },
      strict,
    ),
    Type.Object(
      {
        ...gestureReceipt,
        end: coordinate,
        target: Type.Optional(reference),
        endTarget: reference,
      },
      strict,
    ),
  ],
  { $id: "InputResult" },
);
export type InputResult = Static<typeof InputResultSchema>;

export const InputErrorDataSchema = Type.Union(
  [
    Type.Object({
      delivery: Type.Literal("not_sent"),
      release: Type.Optional(Type.Never()),
      completedTaps: Type.Optional(Type.Never()),
    }),
    Type.Object(
      {
        delivery: Type.Literal("unknown"),
        release: Type.Optional(Type.Never()),
        completedTaps: Type.Optional(Type.Never()),
      },
      strict,
    ),
    Type.Object({
      delivery: Type.Literal("unknown"),
      release: Type.Literal("unknown"),
      completedTaps: Type.Optional(Type.Literal(1)),
    }),
    Type.Object({
      delivery: Type.Literal("unknown"),
      release: Type.Literal("confirmed"),
      completedTaps: Type.Optional(Type.Union([Type.Literal(1), Type.Literal(2)])),
    }),
  ],
  { $id: "InputErrorData" },
);
export type InputErrorData = Static<typeof InputErrorDataSchema>;

export const daemonContracts = {
  [DaemonMethod.CLI_HELLO]: { params: CliHelloParamsSchema, result: CliHelloResultSchema },
  [DaemonMethod.DAEMON_STATUS]: { params: EmptyParamsSchema, result: DaemonStatusResultSchema },
  [DaemonMethod.DAEMON_STOP]: { params: EmptyParamsSchema, result: DaemonStopResultSchema },
  [DaemonMethod.DEVICES_LIST]: { params: EmptyParamsSchema, result: DevicesListResultSchema },
  [DaemonMethod.APPS_LIST]: { params: AppsListParamsSchema, result: AppsListResultSchema },
  [DaemonMethod.LOCK_ACQUIRE]: { params: LockAcquireParamsSchema, result: LockViewSchema },
  [DaemonMethod.LOCK_RELEASE]: { params: LockReleaseParamsSchema, result: LockReleaseResultSchema },
  [DaemonMethod.LOCK_LIST]: { params: EmptyParamsSchema, result: LockListResultSchema },
  [DaemonMethod.TREE_GET]: {
    params: TreeGetParamsSchema,
    result: Type.Union([TreeGetTextResultSchema, TreeGetYamlResultSchema, TreeGetJsonResultSchema]),
  },
  [DaemonMethod.LOCATE]: { params: LocateParamsSchema, result: LocateResultSchema },
  [DaemonMethod.FIND]: { params: FindParamsSchema, result: FindResultSchema },
  [DaemonMethod.EVAL]: { params: EvalParamsSchema, result: EvalResultSchema },
  [DaemonMethod.LOGS]: { params: LogsParamsSchema, result: EmptyParamsSchema },
  [DaemonMethod.INPUT]: { params: InputParamsSchema, result: InputResultSchema },
} as const satisfies Record<DaemonMethodName, { params: TSchema; result: TSchema }>;

export type DaemonParams<M extends DaemonMethodName> = Static<
  (typeof daemonContracts)[M]["params"]
>;
export type DaemonResult<M extends DaemonMethodName> = Static<
  (typeof daemonContracts)[M]["result"]
>;
