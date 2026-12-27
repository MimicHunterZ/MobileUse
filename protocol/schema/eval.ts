import { type Static, type TUnsafe, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, type JsonValue, JsonValueSchema } from "./common.ts";
import { strictObject } from "./objects.ts";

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
    strictObject("EvalUnbound", { kind: Type.Literal("unbound") }),
    strictObject("EvalNode", {
      kind: Type.Literal("node"),
      localId: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
    }),
    strictObject("EvalObject", {
      kind: Type.Literal("object"),
      handle: ObjectHandleSchema,
    }),
  ],
  { $id: "EvalTarget" },
);
export type EvalTarget = Static<typeof EvalTargetSchema>;
export const AndroidEvalParamsSchema = strictObject("AndroidEvalParams", {
  dex: Type.Array(name, { minItems: 1 }),
  target: EvalTargetSchema,
  thread: EvalThreadSchema,
});
export type AndroidEvalParams = Static<typeof AndroidEvalParamsSchema>;
export const IosEvalResolveParamsSchema = strictObject("IosEvalResolveParams", {
  target: EvalTargetSchema,
});
export type IosEvalResolveParams = Static<typeof IosEvalResolveParamsSchema>;
const iosPinId = Type.String({ pattern: "^[A-Za-z0-9_-]+$" });
export const IosEvalResolveResultSchema = strictObject("IosEvalResolveResult", {
  session: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
  bridgeModule: Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]*$" }),
  pinId: iosPinId,
  address: Type.Optional(Type.String({ pattern: "^0x[1-9a-f][0-9a-f]*$" })),
});
export type IosEvalResolveResult = Static<typeof IosEvalResolveResultSchema>;
export const IosEvalExecuteParamsSchema = strictObject("IosEvalExecuteParams", { pinId: iosPinId });
export type IosEvalExecuteParams = Static<typeof IosEvalExecuteParamsSchema>;
export const EvalReleaseParamsSchema = strictObject("EvalReleaseParams", {
  pinId: name,
});
export type EvalReleaseParams = Static<typeof EvalReleaseParamsSchema>;
export const EvalReleaseResultSchema = strictObject("EvalReleaseResult", {
  released: Type.Boolean(),
});
export type EvalReleaseResult = Static<typeof EvalReleaseResultSchema>;
const pinTtlMs = Type.Optional(Type.Integer({ minimum: 1, maximum: 0x7fffffff }));
export const FlutterEvalResolveRpcParamsSchema = strictObject("FlutterEvalResolveRpcParams", {
  target: EvalTargetSchema,
  pinTtlMs,
});
export type FlutterEvalResolveRpcParams = Static<typeof FlutterEvalResolveRpcParamsSchema>;
export const FlutterEvalResolveParamsSchema = strictObject("FlutterEvalResolveParams", {
  target: EvalTargetSchema,
  session: Type.Integer({ minimum: 1, maximum: 0x7fffffff }),
  pinTtlMs,
});
export type FlutterEvalResolveParams = Static<typeof FlutterEvalResolveParamsSchema>;
export const FlutterEvalResolveResultSchema = strictObject("FlutterEvalResolveResult", {
  vmServiceUri: name,
  isolateId: name,
  pinId: name,
});
export type FlutterEvalResolveResult = Static<typeof FlutterEvalResolveResultSchema>;
export const FlutterEvalCloseParamsSchema = strictObject("FlutterEvalCloseParams", {
  session: FlutterEvalResolveParamsSchema.properties.session,
});
export type FlutterEvalCloseParams = Static<typeof FlutterEvalCloseParamsSchema>;

// The VM Service adds routing fields and passes extension parameters as strings.
export const FLUTTER_EVAL_EXTENSION = "ext.mobileuse.eval";
export const FlutterEvalExtensionParamsSchema = Type.Object(
  { pinId: name, timeoutMs: Type.String({ pattern: "^[1-9][0-9]*$" }) },
  { $id: "FlutterEvalExtensionParams" },
);
export type FlutterEvalExtensionParams = Static<typeof FlutterEvalExtensionParamsSchema>;
export const FlutterEvalExtensionErrorSchema = strictObject("FlutterEvalExtensionError", {
  code: ErrorCodeSchema,
  message: Type.String(),
});
export const EvalHandleSchema = strictObject("EvalHandle", {
  handle: ObjectHandleSchema,
  type: name,
});
export const EvalValueSummarySchema = strictObject("EvalValueSummary", {
  type: name,
  description: Type.String(),
});
export const EvalValueSchema = strictObject("EvalValue", {
  value: JsonValueSchema as TUnsafe<JsonValue>,
  handles: Type.Array(ObjectHandleSchema),
});
export type EvalValue = Static<typeof EvalValueSchema>;
export const EvalExecutionSchema = Type.Union(
  [Type.Literal("not_started"), Type.Literal("failed"), Type.Literal("unknown")],
  { $id: "EvalExecution" },
);
export const EvalErrorDataSchema = strictObject("EvalErrorData", {
  execution: EvalExecutionSchema,
});
export type EvalErrorData = Static<typeof EvalErrorDataSchema>;
