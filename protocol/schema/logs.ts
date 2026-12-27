import { type Static, Type } from "@sinclair/typebox";

const strict = { additionalProperties: false } as const;
const name = Type.String({ minLength: 1 });
const id = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const levels = ["verbose", "debug", "info", "warn", "error", "fatal"] as const;
export const LogLevels = Object.freeze(levels);
export type LogLevel = (typeof LogLevels)[number];
const level = Type.Union(LogLevels.map((value) => Type.Literal(value)));

export const LogsParamsSchema = Type.Object(
  {
    lock: Type.Optional(name),
    device: Type.Optional(name),
    app: Type.Optional(Type.Array(name, { minItems: 1 })),
    process: Type.Optional(Type.Array(name, { minItems: 1 })),
    pid: Type.Optional(Type.Array(id, { minItems: 1 })),
    tid: Type.Optional(Type.Array(id, { minItems: 1 })),
    tag: Type.Optional(Type.Array(name, { minItems: 1 })),
    level: Type.Optional(Type.Array(level, { minItems: 1 })),
    text: Type.Optional(Type.Array(name, { minItems: 1 })),
    follow: Type.Optional(Type.Boolean()),
    launch: Type.Optional(Type.Boolean()),
    sinceMs: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
    deadlineMs: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  },
  strict,
);
export type LogsParams = Static<typeof LogsParamsSchema>;

export const LogRecordSchema = Type.Object(
  {
    source: Type.Union([
      Type.Literal("logcat"),
      Type.Literal("oslog"),
      Type.Literal("stdout"),
      Type.Literal("stderr"),
    ]),
    timestamp: Type.Optional(name),
    receivedAt: Type.Optional(name),
    app: Type.Optional(name),
    process: Type.Optional(name),
    pid: Type.Optional(id),
    tid: Type.Optional(id),
    uid: Type.Optional(id),
    level: Type.Optional(level),
    nativeLevel: Type.Optional(name),
    tag: Type.Optional(Type.String()),
    buffer: Type.Optional(name),
    subsystem: Type.Optional(Type.String()),
    category: Type.Optional(Type.String()),
    library: Type.Optional(name),
    message: Type.String(),
  },
  strict,
);
export type LogRecord = Static<typeof LogRecordSchema>;

export const LOGS_DELIVER = "logs.deliver";
const payload = Type.Union([
  Type.Object({ ready: Type.Literal(true) }, strict),
  Type.Object({ records: Type.Array(LogRecordSchema, { minItems: 1 }) }, strict),
]);
export type LogPayload = Static<typeof payload>;
export const LogDeliverySchema = Type.Object(
  { requestId: name, payload: Type.Union([payload, Type.Object({ messagePart: name }, strict)]) },
  strict,
);
export type LogDelivery = Static<typeof LogDeliverySchema>;

export const LogDeliveryResultSchema = Type.Boolean();
export type LogDeliveryResult = Static<typeof LogDeliveryResultSchema>;
