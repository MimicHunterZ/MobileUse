import { type Static, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, JsonObjectSchema, type JsonValue, JsonValueSchema } from "./common.ts";
import { strictObject } from "./objects.ts";

export const RpcErrorSchema = strictObject("RpcError", {
  code: ErrorCodeSchema,
  message: Type.String(),
  data: Type.Optional(JsonObjectSchema),
});
export type RpcError = {
  code: Static<typeof ErrorCodeSchema>;
  message: string;
  data?: Record<string, JsonValue>;
};

export const RpcRequestSchema = strictObject("RpcRequest", {
  id: Type.String({ minLength: 1 }),
  method: Type.String({ minLength: 1 }),
  params: Type.Optional(JsonObjectSchema),
  timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type RpcRequest = {
  id: string;
  method: string;
  params?: Record<string, JsonValue>;
  timeoutMs?: number;
};

export const RpcSuccessResponseSchema = strictObject("RpcSuccessResponse", {
  id: Type.String({ minLength: 1 }),
  result: JsonValueSchema,
});
export type RpcSuccessResponse = {
  id: string;
  result: JsonValue;
};

export const RpcErrorResponseSchema = strictObject("RpcErrorResponse", {
  id: Type.String({ minLength: 1 }),
  error: RpcErrorSchema,
});
export type RpcErrorResponse = {
  id: string;
  error: RpcError;
};

export const RpcResponseSchema = Type.Union([RpcSuccessResponseSchema, RpcErrorResponseSchema], {
  $id: "RpcResponse",
});
export type RpcResponse = RpcSuccessResponse | RpcErrorResponse;

export const RpcCancelSchema = strictObject("RpcCancel", {
  id: Type.String({ minLength: 1 }),
});
export type RpcCancel = Static<typeof RpcCancelSchema>;

export const RpcEventSchema = strictObject("RpcEvent", {
  method: Type.String({ minLength: 1 }),
  params: Type.Optional(JsonObjectSchema),
});
export type RpcEvent = {
  method: string;
  params?: Record<string, JsonValue>;
};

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
export type RpcMessage = RpcRequest | RpcSuccessResponse | RpcErrorResponse | RpcCancel | RpcEvent;
