import { type Static, type TUnsafe, Type } from "@sinclair/typebox";
import { type JsonValue, JsonValueSchema } from "./common.ts";

const strict = { additionalProperties: false } as const;
const name = Type.String({ minLength: 1 });
export const ObjectHandleSchema = Type.String({ pattern: "^obj_[a-f0-9]{32}$" });
export const EvalThreadSchema = Type.Union([Type.Literal("main"), Type.Literal("worker")], {
  $id: "EvalThread",
});
export type EvalThread = Static<typeof EvalThreadSchema>;
export const EvalThreads = Object.freeze(EvalThreadSchema.anyOf.map((option) => option.const));
export const EvalRuntimeSchema = Type.Union([Type.Literal("native"), Type.Literal("flutter")], {
  $id: "EvalRuntime",
});
export type EvalRuntime = Static<typeof EvalRuntimeSchema>;
export const EvalRuntimes = Object.freeze(EvalRuntimeSchema.anyOf.map((option) => option.const));
export const EvalTargetSchema = Type.Union(
  [
    Type.Object({ kind: Type.Literal("unbound") }, { $id: "EvalUnbound", ...strict }),
    Type.Object(
      {
        kind: Type.Literal("node"),
        localId: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
      },
      { $id: "EvalNode", ...strict },
    ),
    Type.Object(
      {
        kind: Type.Literal("object"),
        handle: ObjectHandleSchema,
      },
      { $id: "EvalObject", ...strict },
    ),
  ],
  { $id: "EvalTarget" },
);
export type EvalTarget = Static<typeof EvalTargetSchema>;
export const AndroidEvalParamsSchema = Type.Object(
  {
    dex: Type.Array(name, { minItems: 1 }),
    target: EvalTargetSchema,
    thread: EvalThreadSchema,
  },
  { $id: "AndroidEvalParams", ...strict },
);
export type AndroidEvalParams = Static<typeof AndroidEvalParamsSchema>;
export const IosEvalResolveParamsSchema = Type.Object(
  {
    target: EvalTargetSchema,
  },
  { $id: "IosEvalResolveParams", ...strict },
);
export type IosEvalResolveParams = Static<typeof IosEvalResolveParamsSchema>;
export const IosEvalResolveResultSchema = Type.Object(
  {
    session: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
    bridgeModule: Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }),
    pinId: Type.Optional(name),
    address: Type.Optional(Type.String({ pattern: "^0x[1-9a-f][0-9a-f]*$" })),
  },
  { $id: "IosEvalResolveResult", ...strict },
);
export type IosEvalResolveResult = Static<typeof IosEvalResolveResultSchema>;
export const EvalReleaseParamsSchema = Type.Object(
  {
    pinId: name,
  },
  { $id: "EvalReleaseParams", ...strict },
);
export type EvalReleaseParams = Static<typeof EvalReleaseParamsSchema>;
export const EvalReleaseResultSchema = Type.Object(
  {
    released: Type.Boolean(),
  },
  { $id: "EvalReleaseResult", ...strict },
);
export type EvalReleaseResult = Static<typeof EvalReleaseResultSchema>;
const pinTtlMs = Type.Optional(Type.Integer({ minimum: 1, maximum: 0x7fffffff }));
export const FlutterEvalResolveRpcParamsSchema = Type.Object(
  { target: EvalTargetSchema, pinTtlMs },
  { $id: "FlutterEvalResolveRpcParams", ...strict },
);
export type FlutterEvalResolveRpcParams = Static<typeof FlutterEvalResolveRpcParamsSchema>;
export const FlutterEvalResolveParamsSchema = Type.Object(
  {
    target: EvalTargetSchema,
    session: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
    pinTtlMs,
  },
  { $id: "FlutterEvalResolveParams", ...strict },
);
export type FlutterEvalResolveParams = Static<typeof FlutterEvalResolveParamsSchema>;
export const FlutterEvalResolveResultSchema = Type.Object(
  {
    vmServiceUri: name,
    isolateId: name,
    pinId: Type.Optional(name),
  },
  { $id: "FlutterEvalResolveResult", ...strict },
);
export type FlutterEvalResolveResult = Static<typeof FlutterEvalResolveResultSchema>;
export const EvalHandleSchema = Type.Object(
  {
    handle: ObjectHandleSchema,
    type: name,
  },
  { $id: "EvalHandle", ...strict },
);
export const EvalValueSummarySchema = Type.Object(
  {
    type: name,
    description: Type.String(),
  },
  { $id: "EvalValueSummary", ...strict },
);
export const EvalValueSchema = Type.Object(
  {
    value: JsonValueSchema as TUnsafe<JsonValue>,
    handles: Type.Array(ObjectHandleSchema),
  },
  { $id: "EvalValue", ...strict },
);
export type EvalValue = Static<typeof EvalValueSchema>;
export const EvalExecutionSchema = Type.Union(
  [Type.Literal("not_started"), Type.Literal("failed"), Type.Literal("unknown")],
  { $id: "EvalExecution" },
);
export const EvalErrorDataSchema = Type.Object(
  {
    execution: EvalExecutionSchema,
  },
  { $id: "EvalErrorData", ...strict },
);
export type EvalErrorData = Static<typeof EvalErrorDataSchema>;
