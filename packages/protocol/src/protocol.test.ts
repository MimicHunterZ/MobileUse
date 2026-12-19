import { describe, expect, expectTypeOf, it } from "vitest";
import {
  AndroidEvalParamsSchema,
  checkSchema,
  classifyRpcMessage,
  DaemonMethod,
  EvalValueSchema,
  isEvalValue,
  isRpcMessage,
  isUiGetTreeResult,
  isUiLocateResult,
  type JsonValue,
  type LocateResult,
  matchesDaemonResult,
  matchesEvalError,
  type RpcMessage,
  SdkMethod,
  type SdkMethodName,
  SdkModule,
  UiGetTreeParamsSchema,
  UiGetTreeResultSchema,
  UiLocateParamsSchema,
  UiLocateResultSchema,
  validateCompleteTree,
} from "./index.ts";

describe("@mimichunterz/mobileuse-protocol", () => {
  it("validates deep eval results without losing target or thread checks", () => {
    const params = { thread: "worker", target: "@1", code: "app", deadlineMs: 1 } as const;
    let value: JsonValue = 42;
    for (let i = 0; i < 5000; i++) value = [{ child: value }];
    const result = { thread: "worker", target: "@1", value };
    expect(isEvalValue({ value })).toBe(true);
    expect(isEvalValue({ value: [Number.NaN] })).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, result)).toBe(true);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, { ...result, target: "@2" })).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, { ...result, thread: "main" })).toBe(
      false,
    );
  });

  it("requires consistent eval error codes and execution states", () => {
    expect(matchesEvalError("EVAL_FAILED", { execution: "failed" })).toBe(true);
    expect(matchesEvalError("EVAL_FAILED", { execution: "not_started" })).toBe(false);
    expect(matchesEvalError("COMPILE_ERROR", { execution: "unknown" })).toBe(false);
    expect(matchesEvalError("STALE_REF", { execution: "failed" })).toBe(false);
    expect(matchesEvalError("TIMEOUT", { execution: "unknown" })).toBe(true);
    expect(matchesEvalError("TIMEOUT", { execution: "not_started" })).toBe(true);
  });

  it("rejects a valid locate result for a different requested reference", () => {
    const result = {
      snapshotId: "snap_01",
      ref: "@13",
      location: { kind: "xml", resolution: "live", resource: "demo:layout/main" },
    };
    expect(matchesDaemonResult(DaemonMethod.LOCATE, { ref: 12 }, result)).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.LOCATE, { ref: 13 }, result)).toBe(true);
  });

  it("keeps simulator addresses private to the SDK transport", () => {
    expectTypeOf<Extract<LocateResult["location"], { kind: "uiKitStack" }>>().toBeNever();
    const stack = { kind: "uiKitStack", resolution: "live", addresses: ["0x105feabc3"] };
    const result = { snapshotId: "s", ref: "@1", location: stack };
    expect(isUiLocateResult(stack)).toBe(true);
    expect(isUiLocateResult({ ...stack, addresses: ["-p"] })).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.LOCATE, { ref: 1 }, result)).toBe(false);
    expect(
      matchesDaemonResult(
        DaemonMethod.LOCATE,
        { ref: 1 },
        {
          ...result,
          location: {
            kind: "uiKit",
            resolution: "live",
            calls: [{ sourcePath: "/App/View.m", line: 9, symbol: "-[Page loadView]" }],
          },
        },
      ),
    ).toBe(true);
    const call = { file: "Sources/Panel.swift", line: 2, column: 14, call: "Text" };
    const site = { kind: "swiftUI", resolution: "snapshot", calls: [call] };
    expect(isUiLocateResult(site)).toBe(true);
    expect(isUiLocateResult({ ...site, calls: [{ ...call, file: "../Panel.swift" }] })).toBe(false);
    expect(isUiLocateResult({ ...site, calls: [{ ...call, column: 0 }] })).toBe(false);
    expect(
      isUiLocateResult({
        kind: "interfaceBuilder",
        resolution: "live",
        sourcePath: "Panel.swift",
        line: 5,
        objectId: "id",
      }),
    ).toBe(false);
  });

  it("validates Flutter call order and local ancestry on both sides of the daemon", () => {
    const own = {
      file: "file:///button.dart",
      line: 5,
      column: 2,
      call: "InkWell",
      local: false,
      depth: 0,
    };
    const parent = { ...own, call: "Button", local: true, depth: 3 };
    const location = { kind: "flutter", resolution: "snapshot", calls: [own, parent] };
    const accepts = (value: JsonValue, valid: boolean) => {
      expect(isUiLocateResult(value)).toBe(valid);
      expect(
        matchesDaemonResult(
          DaemonMethod.LOCATE,
          { ref: 1 },
          {
            snapshotId: "s",
            ref: "@1",
            location: value,
          },
        ),
      ).toBe(valid);
    };
    accepts(location, true);
    accepts({ ...location, calls: [parent] }, true);
    accepts({ ...location, resolution: "live" }, false);
    for (const calls of [
      [],
      [parent, own],
      [own, own],
      [{ ...own, depth: 1 }],
      [{ ...own, line: 0 }],
    ]) {
      accepts({ ...location, calls }, false);
    }
  });

  it("rejects unnamed calls and contradictory XML owners at both RPC boundaries", () => {
    const source = {
      kind: "xmlSource",
      resolution: "live",
      resource: "demo:layout/main",
      origin: "aar",
      owner: "demo:widgets:1.0",
      sourcePath: "res/layout/main.xml",
      line: 2,
    };
    expect(isUiLocateResult(source)).toBe(true);
    const invalid: JsonValue[] = [
      { ...source, owner: ":app" },
      { ...source, origin: "project" },
      { ...source, sourcePath: "src/main/res/layout/main.xml" },
      { ...source, resource: "demo:layout/different" },
      {
        kind: "compose",
        resolution: "live",
        calls: [{ file: "Main.kt", packageHash: 1, line: 1, offset: 0, length: 4 }],
      },
    ];
    for (const location of invalid) {
      expect(isUiLocateResult(location)).toBe(false);
      expect(
        matchesDaemonResult(
          DaemonMethod.LOCATE,
          { ref: 1 },
          {
            snapshotId: "snap_01",
            ref: "@1",
            location,
          },
        ),
      ).toBe(false);
    }
  });

  it("keeps verified XML source and the system's APK candidate distinct", () => {
    const source = {
      kind: "xmlSource",
      resolution: "live",
      resource: "demo:layout/main",
      origin: "project",
      owner: ":app",
      sourcePath: "src/main/res/layout/main.xml",
      line: 12,
    };
    expect(isUiLocateResult(source)).toBe(true);
    expect(checkSchema(UiLocateResultSchema, { ...source, origin: "unknown" })).toBe(false);
    expect(checkSchema(UiLocateResultSchema, { ...source, candidateLine: 12 })).toBe(false);
    for (const sourcePath of [
      "/src/res/layout/main.xml",
      "C:/res/layout/main.xml",
      "src/../res/layout/main.xml",
      "src/res/notlayout/main.xml",
    ]) {
      expect(checkSchema(UiLocateResultSchema, { ...source, sourcePath })).toBe(false);
    }
    expect(
      checkSchema(UiLocateResultSchema, {
        kind: "xml",
        resolution: "live",
        resource: source.resource,
        candidateLine: 12,
      }),
    ).toBe(true);
    expect(
      checkSchema(UiLocateResultSchema, {
        kind: "xml",
        resolution: "live",
        resource: source.resource,
        sourcePath: source.sourcePath,
      }),
    ).toBe(false);
  });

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
      [SdkMethod.RUNTIME_EVAL]: { params: AndroidEvalParamsSchema, result: EvalValueSchema },
      [SdkMethod.UI_LOCATE]: { params: UiLocateParamsSchema, result: UiLocateResultSchema },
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

  it("validates known node extensions and preserves arbitrary JSON fields", () => {
    const result = (ext: unknown) => ({
      screen: { width: 1, height: 1, unit: "px", scale: 1, rotation: 0 },
      roots: [
        {
          id: 42,
          origin: "view",
          className: "View",
          simpleName: "View",
          bounds: { x: 0, y: 0, width: 1, height: 1 },
          state: { enabled: true },
          actions: [],
          ext,
        },
      ],
    });
    const invalidExts = [
      { hitPath: { invalid: true } },
      { touch: { blockerIds: ["bad"] } },
      { window: { displayId: 0 } },
      { gesture: { priority: "default" } },
      { occlusion: { coverage: "partial", blockers: [] } },
      { actionParams: "invalid" },
      { actionParams: { drag: { axis: "diagonal" } } },
      { actionParams: { drag: { minimumDistance: -1 } } },
      { actionParams: { drag: { minimumDistance: Number.NaN } } },
      { actionParams: { drag: { minimumDistance: Number.POSITIVE_INFINITY } } },
      { actionParams: { swipe: { direction: "sideways" } } },
      { actionParams: { longClick: { minimumDurationMs: "slow" } } },
      { actionParams: { longClick: { minimumDurationMs: -10 } } },
      { actionParams: { longPressDrag: { minimumDurationMs: 100, minimumDistance: -1 } } },
      { actionParams: { pinch: { minimumDistance: 10 } } },
      { actionParams: { drag: { axis: "horizontal", direction: "left" } } },
    ];
    for (const ext of invalidExts) expect(isUiGetTreeResult(result(ext))).toBe(false);
    const incomplete = { ...result({ gesture: {} }), truncated: true };
    expect(validateCompleteTree(incomplete)).toMatchObject({ ok: false, code: "TIMEOUT" });
    const valid = result({
      vendor: { children: [null, false, { value: 1 }] },
      gesture: { priority: "default", tree: { kind: "unknown", children: ["opaque"] } },
    });
    expect(validateCompleteTree(valid)).toEqual({ ok: true, value: valid });
    expect(
      validateCompleteTree(result({ actionParams: { drag: { minimumDistance: -1 } } })),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("node 42 ext.actionParams.drag.minimumDistance: Expected"),
    });
    expect(
      validateCompleteTree(
        result({
          hitPath: {
            clip: { x: 0, y: 0, width: 1, height: 1 },
            evenOdd: false,
            elements: [
              { verb: "M", coords: [0, 0] },
              { verb: "L", coords: [1] },
            ],
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("node 42 ext.hitPath.elements[1].coords: Expected"),
    });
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
