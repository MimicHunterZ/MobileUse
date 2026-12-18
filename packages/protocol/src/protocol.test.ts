import { describe, expect, it } from "vitest";
import {
  type checkSchema,
  classifyRpcMessage,
  isRpcMessage,
  isUiGetTreeResult,
  type RpcMessage,
  SdkMethod,
  type SdkMethodName,
  SdkModule,
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
} from "./index.ts";

describe("@mimichunterz/mobileuse-protocol", () => {
  it("distinguishes RPC messages by field presence, including null results", () => {
    const cases: [RpcMessage, string][] = [
      [{ id: "1", method: SdkMethod.UI_GET_TREE }, "request"],
      [{ id: "1", result: null }, "successResponse"],
      [{ id: "1", error: { code: "NOT_FOUND", message: "missing" } }, "errorResponse"],
      [{ id: "1" }, "cancel"],
      [{ method: SdkMethod.PING }, "event"],
    ];
    for (const [message, kind] of cases) {
      expect(isRpcMessage(message)).toBe(true);
      expect(classifyRpcMessage(message).kind).toBe(kind);
    }
  });

  it("accounts for every SDK method as a module request or a session event", () => {
    const events = [
      SdkMethod.SESSION_HELLO,
      SdkMethod.SESSION_WELCOME,
      SdkMethod.SESSION_FOREGROUND,
      SdkMethod.SESSION_KEYBOARD,
      SdkMethod.SESSION_REJECT,
      SdkMethod.PING,
      SdkMethod.PONG,
    ] as const;
    type RequestMethod = Exclude<SdkMethodName, (typeof events)[number]>;
    type Schema = Parameters<typeof checkSchema>[0];
    const requests = {
      [SdkMethod.UI_GET_TREE]: { params: UiGetTreeParamsSchema, result: UiGetTreeResultSchema },
    } satisfies Record<RequestMethod, { params: Schema; result: Schema }>;

    const moduleMethods = Object.values(SdkModule).flatMap(({ NAME, ...rest }) =>
      Object.values(rest).map((method) => `${NAME}.${method}`),
    );
    expect([...events, ...Object.keys(requests)].sort()).toEqual(Object.values(SdkMethod).sort());
    expect(moduleMethods.sort()).toEqual(Object.keys(requests).sort());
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
    const result = {
      screen: { width: 1, height: 1, unit: "px", scale: 1, rotation: 0 },
      roots: [root],
    };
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
