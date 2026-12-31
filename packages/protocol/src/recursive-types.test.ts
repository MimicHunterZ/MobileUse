import { expect, expectTypeOf, it } from "vitest";
import {
  checkSchema,
  type JsonValue,
  type PageNode,
  PageNodeSchema,
  type RawNode,
  RawNodeSchema,
  type RpcSuccessResponse,
  RpcSuccessResponseSchema,
} from "./index.ts";

it("narrows nested page and RPC payloads without trusting unknown descendants", () => {
  const page = { id: 1, className: "Example.Page", simpleName: "Page" };
  const tree: unknown = { ...page, children: [page] };
  expect.assert(checkSchema(PageNodeSchema, tree));
  expectTypeOf(tree.children).toEqualTypeOf<PageNode[] | undefined>();
  expect(tree.children?.[0]?.simpleName).toBe("Page");

  const response: unknown = { id: "r", result: [tree, null] };
  expect.assert(checkSchema(RpcSuccessResponseSchema, response));
  expectTypeOf(response.result).toEqualTypeOf<JsonValue>();
  expectTypeOf<{ id: string; result: [undefined] }>().not.toExtend<RpcSuccessResponse>();
  expect(checkSchema(RpcSuccessResponseSchema, { id: "r", result: [undefined] })).toBe(false);
});

it("checks descendants of the mutable node model against the same schema", () => {
  const node = {
    id: 2,
    className: "Example.Button",
    simpleName: "Button",
    bounds: { x: 1, y: 1, width: 2, height: 2 },
    state: { enabled: true },
    actions: [],
    origin: "view",
  };
  const value: unknown = { ...node, children: [node] };
  expect.assert(checkSchema(RawNodeSchema, value));
  expectTypeOf(value.children).toEqualTypeOf<RawNode[] | undefined>();
  expectTypeOf<typeof value>().not.toBeAny();
  expectTypeOf<{ children: [{ id: number }] }>().not.toExtend<Pick<RawNode, "children">>();
  expect(checkSchema(RawNodeSchema, { ...node, children: [{ id: 3 }] })).toBe(false);
});
