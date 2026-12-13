import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyRpcMessage,
  isRpcMessage,
  isSessionHelloParams,
  isUiGetTreeResult,
  type RpcMessage,
} from "./index.ts";

const fixturePath = resolve(import.meta.dirname, "../../../protocol/fixtures/contract.json");
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
  rpcMessages: unknown[];
  sessionHello: unknown;
  uiGetTreeResult: unknown;
};

describe("@mimichunterz/mobileuse-protocol", () => {
  it("validates and classifies all RPC fixture messages including result:null vs cancel", () => {
    const kinds: string[] = [];
    for (const raw of fixture.rpcMessages) {
      expect(isRpcMessage(raw)).toBe(true);
      kinds.push(classifyRpcMessage(raw as RpcMessage).kind);
    }
    expect(kinds).toEqual([
      "request",
      "successResponse",
      "successResponse",
      "errorResponse",
      "cancel",
      "event",
    ]);
  });

  it("validates sessionHello fixture", () => {
    expect(isSessionHelloParams(fixture.sessionHello)).toBe(true);
  });

  it("validates uiGetTreeResult fixture with recursive nodes and all visibility variants", () => {
    expect(isUiGetTreeResult(fixture.uiGetTreeResult)).toBe(true);
  });

  it("checks deeply nested UI responses down to the leaf", () => {
    const leaf = {
      id: 1,
      origin: "flutter",
      className: "flutter.Text",
      simpleName: "Text",
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      state: { enabled: true },
      actions: [] as string[],
    };
    let root: unknown = leaf;
    for (let id = 2; id <= 1000; id++) root = { ...leaf, id, actions: [], children: [root] };
    const result = { ...(fixture.uiGetTreeResult as object), roots: [root] };
    expect(isRpcMessage({ id: "1", result })).toBe(true);
    expect(isUiGetTreeResult(result)).toBe(true);
    leaf.actions.push("invalid");
    expect(isUiGetTreeResult(result)).toBe(false);
  });

  it("rejects invalid error code", () => {
    expect(
      isRpcMessage({
        id: "bad-1",
        error: { code: "UNKNOWN_CODE", message: "nope" },
      }),
    ).toBe(false);
  });
});
