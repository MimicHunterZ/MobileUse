import { type Static, type TSchema, Type } from "@sinclair/typebox";

export const PROTOCOL_VERSION = 3 as const;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024; // 16 MiB
export const IOS_SIMULATOR_PORT_START = 27100;
export const IOS_SIMULATOR_PORT_END = 27119;
export const IOS_EVAL_WORKER_THREAD_NAME = "io.github.mimichunterz.mobileuse.eval-worker";

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export const JsonValueSchema: TSchema = Type.Recursive(
  (Self) =>
    Type.Union([
      Type.String(),
      Type.Number(),
      Type.Boolean(),
      Type.Null(),
      Type.Array(Self),
      Type.Record(Type.String(), Self),
    ]),
  { $id: "JsonValue" },
);

export const JsonObjectSchema = Type.Record(Type.String(), JsonValueSchema, {
  $id: "JsonObject",
});

export const ErrorCodeValues = [
  "INVALID_ARGS",
  "AMBIGUOUS",
  "NOT_FOUND",
  "STALE_REF",
  "OFFSCREEN",
  "NOT_HITTABLE",
  "LOCK_REQUIRED",
  "DEVICE_BUSY",
  "ASSERTION_FAILED",
  "UNSUPPORTED",
  "PROTOCOL_MISMATCH",
  "TIMEOUT",
  "APP_NOT_FOREGROUND",
  "DISCONNECTED",
  "TAP_MISSED",
  "NOT_DELIVERED",
  "COMPILE_ERROR",
  "EVAL_FAILED",
  "INTERNAL",
] as const;

export const ErrorCodeSchema = Type.Union(
  ErrorCodeValues.map((value) => Type.Literal(value)),
  { $id: "ErrorCode" },
);
export type ErrorCode = (typeof ErrorCodeValues)[number];

export const PlatformSchema = Type.Union([Type.Literal("android"), Type.Literal("ios")], {
  $id: "Platform",
});
export type Platform = Static<typeof PlatformSchema>;

export const ScreenUnitSchema = Type.Union([Type.Literal("px"), Type.Literal("pt")], {
  $id: "ScreenUnit",
});
export type ScreenUnit = Static<typeof ScreenUnitSchema>;

export const PointSchema = Type.Object(
  {
    x: Type.Number(),
    y: Type.Number(),
  },
  { $id: "Point", additionalProperties: false },
);
export type Point = Static<typeof PointSchema>;

export const RectSchema = Type.Object(
  {
    x: Type.Number(),
    y: Type.Number(),
    width: Type.Number(),
    height: Type.Number(),
  },
  { $id: "Rect", additionalProperties: false },
);
export type Rect = Static<typeof RectSchema>;

export const ScreenInfoSchema = Type.Object(
  {
    width: Type.Integer(),
    height: Type.Integer(),
    unit: ScreenUnitSchema,
    scale: Type.Number(),
    rotation: Type.Union([Type.Literal(0), Type.Literal(90), Type.Literal(180), Type.Literal(270)]),
    windowOrigin: Type.Optional(PointSchema),
    hasWindowFocus: Type.Optional(Type.Boolean()),
  },
  { $id: "ScreenInfo", additionalProperties: false },
);
export type ScreenInfo = Static<typeof ScreenInfoSchema>;
