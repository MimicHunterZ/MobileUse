import { type Static, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, JsonObjectSchema, JsonValueSchema } from "./common.ts";
import { strictObject } from "./objects.ts";

export const RpcErrorSchema = strictObject("RpcError", {
  code: ErrorCodeSchema,
  message: Type.String(),
  data: Type.Optional(JsonObjectSchema),
});
export type RpcError = Static<typeof RpcErrorSchema>;

export const RpcRequestSchema = strictObject("RpcRequest", {
  id: Type.String({ minLength: 1 }),
  method: Type.String({ minLength: 1 }),
  params: Type.Optional(JsonObjectSchema),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type RpcRequest = Static<typeof RpcRequestSchema>;

export const RpcSuccessResponseSchema = strictObject("RpcSuccessResponse", {
  id: Type.String({ minLength: 1 }),
  result: JsonValueSchema,
});
export type RpcSuccessResponse = Static<typeof RpcSuccessResponseSchema>;

export const RpcErrorResponseSchema = strictObject("RpcErrorResponse", {
  id: Type.String({ minLength: 1 }),
  error: RpcErrorSchema,
});
export type RpcErrorResponse = Static<typeof RpcErrorResponseSchema>;

export const RpcResponseSchema = Type.Union([RpcSuccessResponseSchema, RpcErrorResponseSchema], {
  $id: "RpcResponse",
});
export type RpcResponse = Static<typeof RpcResponseSchema>;

export const RpcCancelSchema = strictObject("RpcCancel", {
  id: Type.String({ minLength: 1 }),
});
export type RpcCancel = Static<typeof RpcCancelSchema>;

export const RpcEventSchema = strictObject("RpcEvent", {
  method: Type.String({ minLength: 1 }),
  params: Type.Optional(JsonObjectSchema),
});
export type RpcEvent = Static<typeof RpcEventSchema>;

export const RpcMessageSchema = Type.Union(
  [
    RpcRequestSchema,
    RpcSuccessResponseSchema,
    RpcErrorResponseSchema,
    RpcCancelSchema,
    RpcEventSchema,
  ],
  { $id: "RpcMessage" },
);
export type RpcMessage = Static<typeof RpcMessageSchema>;
