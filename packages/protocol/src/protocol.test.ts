import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkSchema,
  classifyRpcMessage,
  isRpcMessage,
  isSessionHelloParams,
  isUiGetTreeResult,
  type RpcMessage,
  SdkMethod,
  type SdkMethodName,
  SdkModule,
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
  UiPrepareTapParamsSchema,
  UiPrepareTapResultSchema,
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

  it("covers every SDK request separately from session and heartbeat events", () => {
    const events = [
      SdkMethod.SESSION_HELLO,
      SdkMethod.SESSION_WELCOME,
      SdkMethod.SESSION_REJECT,
      SdkMethod.PING,
      SdkMethod.PONG,
    ] as const;
    type RequestMethod = Exclude<SdkMethodName, (typeof events)[number]>;
    type Schema = Parameters<typeof checkSchema>[0];
    const requests = {
      [SdkMethod.UI_PREPARE_TAP]: {
        params: UiPrepareTapParamsSchema,
        result: UiPrepareTapResultSchema,
      },
      [SdkMethod.UI_GET_TREE]: { params: UiGetTreeParamsSchema, result: UiGetTreeResultSchema },
    } satisfies Record<RequestMethod, { params: Schema; result: Schema }>;

    expect([...events, ...Object.keys(requests)].sort()).toEqual(Object.values(SdkMethod).sort());
    const moduleMethods = Object.values(SdkModule).flatMap(({ NAME, ...rest }) =>
      Object.values(rest).map((method) => `${NAME}.${method}`),
    );
    expect(moduleMethods.sort()).toEqual(Object.keys(requests).sort());
    const request = fixture.rpcMessages[0] as RpcMessage;
    expect(request).toMatchObject({ method: SdkMethod.UI_GET_TREE });
    const contract = requests[SdkMethod.UI_GET_TREE];
    expect(checkSchema(contract.params, "params" in request ? request.params : undefined)).toBe(
      true,
    );
    expect(checkSchema(contract.result, fixture.uiGetTreeResult)).toBe(true);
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
    for (let id = 2; id <= 6000; id++) root = { ...leaf, id, actions: [], children: [root] };
    const result = { ...(fixture.uiGetTreeResult as object), roots: [root] };
    expect(isRpcMessage({ id: "1", result })).toBe(true);
    expect(isUiGetTreeResult(result)).toBe(true);
    leaf.actions.push("invalid");
    expect(isUiGetTreeResult(result)).toBe(false);
    Object.assign(leaf, { actions: [], ext: { invalid: Number.POSITIVE_INFINITY } });
    expect(isRpcMessage({ id: "1", result })).toBe(false);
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
