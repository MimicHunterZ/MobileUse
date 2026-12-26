import { type Static, Type } from "@sinclair/typebox";

const strict = { additionalProperties: false } as const;
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const nonempty = Type.String({ minLength: 1 });

export const LogLevels = ["verbose", "debug", "info", "warn", "error", "fatal"] as const;
export const LogScopes = ["app", "system", "all"] as const;
export const LogLevelSchema = Type.Union(LogLevels.map((level) => Type.Literal(level)));
export type LogLevel = Static<typeof LogLevelSchema>;
export const LogScopeSchema = Type.Union(LogScopes.map((scope) => Type.Literal(scope)));
export type LogScope = Static<typeof LogScopeSchema>;

export const DEFAULT_LOG_SCOPE = "app" satisfies LogScope;
export const DEFAULT_LOG_BUFFER = "16MiB";
export const DEFAULT_SYSTEM_LOG_BUFFER = "4MiB";

export function parseLogBytes(raw: string): number | undefined {
  const match = /^([1-9]\d*)(B|KiB|MiB)$/.exec(raw);
  if (!match) return undefined;
  const bytes = Number(match[1]) * (match[2] === "MiB" ? 1024 ** 2 : match[2] === "KiB" ? 1024 : 1);
  return Number.isSafeInteger(bytes) ? bytes : undefined;
}

export const LogsParamsSchema = Type.Object(
  {
    lock: Type.Optional(nonempty),
    device: Type.Optional(nonempty),
    app: Type.Optional(nonempty),
    scope: Type.Optional(LogScopeSchema),
    after: Type.Optional(nonempty),
    since: Type.Optional(nonempty),
    level: Type.Optional(LogLevelSchema),
    tag: Type.Optional(nonempty),
    text: Type.Optional(nonempty),
    filter: Type.Optional(nonempty),
    matchCase: Type.Optional(Type.Boolean()),
    projectApps: Type.Optional(nonempty),
    wait: Type.Optional(nonempty),
    mark: Type.Optional(Type.Boolean()),
    launch: Type.Optional(nonempty),
    clear: Type.Optional(Type.Boolean()),
    continuation: Type.Optional(Type.Boolean()),
    exportAt: Type.Optional(count),
    until: Type.Optional(nonempty),
  },
  { $id: "LogsParams", ...strict },
);
export type LogsParams = Static<typeof LogsParamsSchema>;

const state = Type.Union([
  Type.Literal("idle"),
  Type.Literal("starting"),
  Type.Literal("active"),
  Type.Literal("disconnected"),
  Type.Literal("unavailable"),
]);
export type LogState = Static<typeof state>;

const app = { source: Type.Literal("app"), appId: nonempty, sessionId: nonempty, pid: count };
const system = { source: Type.Literal("system") };
const status = { state, reason: Type.Optional(nonempty), lastSequence: count };
export const LogSourceSchema = Type.Union([
  Type.Object({ ...app, ...status }, strict),
  Type.Object({ source: app.source, ...status }, strict),
  Type.Object({ ...system, ...status }, strict),
]);
export type LogSource = Static<typeof LogSourceSchema>;

const record = {
  sequence: count,
  receivedAt: nonempty,
  deviceTime: nonempty,
  level: LogLevelSchema,
  nativeLevel: nonempty,
  message: Type.String(),
  tag: Type.Optional(Type.String()),
  library: Type.Optional(nonempty),
  stdio: Type.Optional(Type.Union([Type.Literal("stdout"), Type.Literal("stderr")])),
  subsystem: Type.Optional(Type.String()),
  category: Type.Optional(Type.String()),
  process: Type.Optional(Type.String()),
  path: Type.Optional(Type.String()),
  uid: Type.Optional(count),
  tid: Type.Optional(count),
  buffer: Type.Optional(Type.String()),
};
export const LogEntrySchema = Type.Union([
  Type.Object({ ...app, ...record }, strict),
  Type.Object(
    { source: app.source, pid: count, appId: Type.Optional(nonempty), ...record },
    strict,
  ),
  Type.Object({ ...system, pid: count, ...record }, strict),
]);
export type LogEntry = Static<typeof LogEntrySchema>;

const gap = {
  reason: Type.Union([
    Type.Literal("evicted"),
    Type.Literal("unconfirmed"),
    Type.Literal("disconnected"),
    Type.Literal("loss"),
  ]),
  resumeCursor: nonempty,
  message: Type.Optional(nonempty),
};
export const LogGapSchema = Type.Union([
  Type.Object({ source: app.source, sessionId: nonempty, ...gap }, strict),
  Type.Object(
    {
      source: app.source,
      ...gap,
      reason: Type.Union([Type.Literal("evicted"), Type.Literal("loss")]),
    },
    strict,
  ),
  Type.Object({ ...system, ...gap }, strict),
]);
export type LogGap = Static<typeof LogGapSchema>;

export const LogsResultSchema = Type.Object(
  {
    deviceId: nonempty,
    launched: Type.Optional(
      Type.Object(
        { appId: nonempty, pid: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) },
        strict,
      ),
    ),
    state,
    entries: Type.Array(LogEntrySchema),
    endCursor: nonempty,
    until: nonempty,
    hasMore: Type.Boolean(),
    sources: Type.Array(LogSourceSchema),
    gaps: Type.Array(LogGapSchema),
    unclassified: count,
    filteredThrough: Type.Optional(Type.Object({ app: count, system: count }, strict)),
  },
  { $id: "LogsResult", ...strict },
);
export type LogsResult = Static<typeof LogsResultSchema>;
export const LogQueryResultSchema = Type.Omit(LogsResultSchema, ["filteredThrough"], strict);
export type LogQueryResult = Static<typeof LogQueryResultSchema>;

export const InputLogsSchema = Type.Union([
  Type.Object(
    { cursor: nonempty, state: Type.Literal("active"), warnings: count, errors: count },
    strict,
  ),
  Type.Object({ cursor: nonempty, state, reason: nonempty }, strict),
]);
export type InputLogs = Static<typeof InputLogsSchema>;
