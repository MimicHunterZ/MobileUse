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

  it("rejects invalid error code", () => {
    expect(
      isRpcMessage({
        id: "bad-1",
        error: { code: "UNKNOWN_CODE", message: "nope" },
      }),
    ).toBe(false);
  });
});
