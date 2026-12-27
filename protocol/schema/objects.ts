import { type TProperties, Type } from "@sinclair/typebox";

export const strict = { additionalProperties: false } as const;

export function strictObject<Fields extends TProperties>(id: string, fields: Fields) {
  return Type.Object(fields, { $id: id, ...strict });
}
