import { type Static, Type } from "@sinclair/typebox";
import { ErrorCodeSchema, JsonObjectSchema, type JsonValue, JsonValueSchema } from "./common.ts";

export const RpcErrorSchema = Type.Object(
  {
    code: ErrorCodeSchema,
    message: Type.String(),
    data: Type.Optional(JsonObjectSchema),
  },
  { $id: "RpcError", additionalProperties: false },
);
export type RpcError = {
  code: Static<typeof ErrorCodeSchema>;
  message: string;
  data?: Record<string, JsonValue>;
};

export const RpcRequestSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    method: Type.String({ minLength: 1 }),
    params: Type.Optional(JsonObjectSchema),
    timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { $id: "RpcRequest", additionalProperties: false },
);
export type RpcRequest = {
  id: string;
  method: string;
  params?: Record<string, JsonValue>;
  timeoutMs?: number;
};

export const RpcSuccessResponseSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    result: JsonValueSchema,
  },
  { $id: "RpcSuccessResponse", additionalProperties: false },
);
export type RpcSuccessResponse = {
  id: string;
  result: JsonValue;
};

export const RpcErrorResponseSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
    error: RpcErrorSchema,
  },
  { $id: "RpcErrorResponse", additionalProperties: false },
);
export type RpcErrorResponse = {
  id: string;
  error: RpcError;
};

export const RpcResponseSchema = Type.Union([RpcSuccessResponseSchema, RpcErrorResponseSchema], {
  $id: "RpcResponse",
});
export type RpcResponse = RpcSuccessResponse | RpcErrorResponse;

export const RpcCancelSchema = Type.Object(
  {
    id: Type.String({ minLength: 1 }),
  },
  { $id: "RpcCancel", additionalProperties: false },
);
export type RpcCancel = Static<typeof RpcCancelSchema>;

export const RpcEventSchema = Type.Object(
  {
    method: Type.String({ minLength: 1 }),
    params: Type.Optional(JsonObjectSchema),
  },
  { $id: "RpcEvent", additionalProperties: false },
);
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
