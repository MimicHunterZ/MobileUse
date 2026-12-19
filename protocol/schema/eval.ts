import { type Static, type TUnsafe, Type } from "@sinclair/typebox";
import { type JsonValue, JsonValueSchema } from "./common.ts";

const strict = { additionalProperties: false } as const;
const name = Type.String({ minLength: 1 });
export const ObjectHandleSchema = Type.String({ pattern: "^obj_[a-f0-9]{32}$" });
export const EvalThreadSchema = Type.Union([Type.Literal("main"), Type.Literal("worker")], {
  $id: "EvalThread",
});
export const EvalTargetSchema = Type.Union(
  [
    Type.Object({ kind: Type.Literal("unbound") }, { $id: "EvalUnbound", ...strict }),
    Type.Object(
      {
        kind: Type.Literal("node"),
        generation: name,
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
export const AndroidEvalParamsSchema = Type.Object(
  {
    dex: Type.Array(name, { minItems: 1 }),
    apkDigests: Type.Optional(
      Type.Array(Type.String({ pattern: "^[a-f0-9]{64}$" }), { minItems: 1 }),
    ),
    target: EvalTargetSchema,
    thread: EvalThreadSchema,
  },
  { $id: "AndroidEvalParams", ...strict },
);
export type AndroidEvalParams = Static<typeof AndroidEvalParamsSchema>;
export const EvalHandleSchema = Type.Object(
  {
    handle: ObjectHandleSchema,
    type: name,
  },
  { $id: "EvalHandle", ...strict },
);
export const EvalValueSchema = Type.Object(
  {
    value: JsonValueSchema as TUnsafe<JsonValue>,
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
