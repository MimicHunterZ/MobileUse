import { type Static, Type } from "@sinclair/typebox";
import { strictObject } from "./objects.ts";

export const InputTypeParamsSchema = strictObject("InputTypeParams", {
  text: Type.String({ minLength: 1 }),
});
export const InputFillParamsSchema = strictObject("InputFillParams", { text: Type.String() });
export const InputPerformEditorActionParamsSchema = strictObject(
  "InputPerformEditorActionParams",
  {},
);
export const InputEditResultSchema = strictObject("InputEditResult", {
  delivery: Type.Literal("sent"),
});
export const InputEditFailureSchema = Type.Union(
  [Type.Literal("not_sent"), Type.Literal("unknown")],
  {
    $id: "InputEditFailure",
  },
);
export const InputEditErrorDataSchema = strictObject("InputEditErrorData", {
  delivery: InputEditFailureSchema,
});
export type InputTypeParams = Static<typeof InputTypeParamsSchema>;
export type InputFillParams = Static<typeof InputFillParamsSchema>;
export type InputPerformEditorActionParams = Static<typeof InputPerformEditorActionParamsSchema>;
export type InputEditResult = Static<typeof InputEditResultSchema>;
export type InputEditErrorData = Static<typeof InputEditErrorDataSchema>;
