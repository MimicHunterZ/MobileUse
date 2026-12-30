import { describe, expect, expectTypeOf, it } from "vitest";
import {
  AndroidEvalParamsSchema,
  checkSchema,
  classifyRpcMessage,
  DaemonMethod,
  EvalReleaseParamsSchema,
  EvalReleaseResultSchema,
  EvalValueSchema,
  FlutterEvalResolveParamsSchema,
  FlutterEvalResolveResultSchema,
  FlutterEvalResolveRpcParamsSchema,
  type GestureTracks,
  gestureDurationMs,
  InputEditResultSchema,
  InputFillParamsSchema,
  InputParamsSchema,
  InputPerformEditorActionParamsSchema,
  InputTypeParamsSchema,
  IosEvalExecuteParamsSchema,
  IosEvalResolveParamsSchema,
  IosEvalResolveResultSchema,
  isEvalReleaseResult,
  isEvalValue,
  isFlutterEvalResolveResult,
  isIosEvalResolveResult,
  isRpcMessage,
  isUiGetTreeResult,
  isUiLocateResult,
  type JsonValue,
  type LocateResult,
  matchesDaemonResult,
  matchesEvalError,
  matchesInputError,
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
  it("binds a gesture receipt to its device, reference, timeline and observation", () => {
    const tracks: GestureTracks = [
      [
        [50, -0.2, 0.5],
        [550.5, 1.2, 0.5],
      ],
      [
        [0, 0.5, 0.5],
        [200, 0.5, 0.5],
      ],
    ];
    const input = { action: "gesture", device: "dev", tracks, deadlineMs: 1000 } as const;
    const bound = { ...input, target: { ref: 12 } };
    const result = {
      action: "gesture",
      deviceId: "dev",
      via: "adb",
      delivery: "sent",
      plannedDurationMs: 550.5,
      actualDurationMs: 574,
      release: "confirmed",
    };
    const ui = { kind: "unavailable", code: "TIMEOUT", message: "Deadline" };
    const observed = { ...result, target: "@12", ui };
    const method = DaemonMethod.INPUT;
    expect(checkSchema(InputParamsSchema, bound)).toBe(true);
    for (const endAction of ["up", "cancel"] as const) {
      expect(checkSchema(InputParamsSchema, { ...bound, endAction })).toBe(true);
      expect(matchesDaemonResult(method, { ...bound, endAction }, observed)).toBe(true);
    }
    expect(checkSchema(InputParamsSchema, { ...input, endAction: "stop" })).toBe(false);
    expect(checkSchema(InputParamsSchema, { ...input, target: { x: 1, y: 2 } })).toBe(false);
    expect(
      matchesDaemonResult(method, { ...input, endAction: "cancel" }, { ...result, via: "indigo" }),
    ).toBe(false);
    const cancel = { ...input, endAction: "cancel" } as const;
    const dtuhid = { ...result, via: "dtuhid" };
    expect(matchesDaemonResult(method, cancel, dtuhid)).toBe(true);
    expect(matchesDaemonResult(method, cancel, { ...dtuhid, release: "unknown" })).toBe(false);
    expect(matchesDaemonResult(method, cancel, { ...dtuhid, actualDurationMs: 550 })).toBe(false);
    expect(gestureDurationMs(tracks)).toBe(550.5);
    expect(matchesDaemonResult(method, input, result)).toBe(true);
    expect(matchesDaemonResult(method, bound, observed)).toBe(true);
    expect(matchesDaemonResult(method, input, { ...result, ui })).toBe(false);
    expect(matchesDaemonResult(method, bound, { ...result, target: "@12" })).toBe(false);
    const tap = { action: "tap", target: { x: 1, y: 2 }, deadlineMs: 1000 } as const;
    expect(matchesDaemonResult(method, tap, result)).toBe(false);
    expect(
      matchesDaemonResult(method, input, {
        deviceId: "dev",
        via: "adb",
        delivery: "sent",
        point: tap.target,
      }),
    ).toBe(false);
    for (const patch of [
      { deviceId: "other" },
      { target: "@13" },
      { plannedDurationMs: 200 },
      { actualDurationMs: 550 },
      { actualDurationMs: Number.POSITIVE_INFINITY },
      { point: tap.target },
      { delivery: "unknown" },
      { release: "unknown" },
    ])
      expect(matchesDaemonResult(method, bound, { ...observed, ...patch })).toBe(false);
    expect(matchesInputError(input, { delivery: "not_sent", release: "confirmed" })).toBe(false);
    expect(
      matchesInputError(input, { delivery: "unknown", release: "confirmed", completedTaps: 1 }),
    ).toBe(false);
  });

  it("binds editor receipts to the original command, with UI even without an app selector", () => {
    const clear = { action: "fill", text: "", deadlineMs: 1000 } as const;
    const type = { ...clear, action: "type", text: "移动" } as const;
    const action = { action: "key", key: "action", deadlineMs: 1000 } as const;
    const enter = { ...action, key: "ENTER" } as const;
    const base = { deviceId: "dev", via: "sdk", delivery: "sent" };
    const ui = { kind: "unavailable", code: "TIMEOUT", message: "timeout" };
    const receipt = { ...base, ui, action: clear.action };
    const method = DaemonMethod.INPUT;
    for (const input of [clear, type, action]) {
      expect(checkSchema(InputParamsSchema, input)).toBe(true);
      expect(checkSchema(InputParamsSchema, { ...input, target: { ref: 12 } })).toBe(false);
      expect(matchesInputError(input, { delivery: "unknown" })).toBe(true);
      expect(matchesInputError(input, { delivery: "unknown", release: "unknown" })).toBe(false);
    }
    expect(checkSchema(InputParamsSchema, { ...clear, action: "type" })).toBe(false);
    expect(checkSchema(InputParamsSchema, { action: "fill", deadlineMs: 1 })).toBe(false);
    expect(matchesDaemonResult(method, clear, receipt)).toBe(true);
    expect(matchesDaemonResult(method, clear, { ...base, action: "fill" })).toBe(false);
    expect(matchesDaemonResult(method, type, receipt)).toBe(false);
    expect(matchesDaemonResult(method, type, { ...receipt, action: "type" })).toBe(true);
    expect(matchesDaemonResult(method, action, { ...base, ui, key: "action" })).toBe(true);
    expect(matchesDaemonResult(method, action, { ...base, ui, key: "action", via: "adb" })).toBe(
      false,
    );
    expect(matchesDaemonResult(method, enter, { ...base, ui, key: "action" })).toBe(false);
    expect(matchesInputError(enter, { delivery: "unknown" })).toBe(false);
    expect(matchesInputError(enter, { delivery: "unknown", release: "unknown" })).toBe(true);
  });

  it("matches an input observation to the requested app, references and diff fields", () => {
    const point = { x: 12, y: 34 };
    const tap = { action: "tap", format: "json", target: point, deadlineMs: 1000 } as const;
    const bound = { ...tap, target: { ref: 4 } };
    const sent = { deviceId: "device", delivery: "sent", via: "adb", point };
    const target = { ...sent, target: "@4" };
    const ui = {
      kind: "diff",
      snapshotId: "snap_02",
      snapshotPath: "current.json",
      baseSnapshotId: "snap_01",
      added: { "@8": { kind: "page", parent: null, index: 0, className: "P", simpleName: "P" } },
      changed: { "@4": { parent: "@1", index: 2, text: null } },
      removed: ["@3"],
    };
    const method = DaemonMethod.INPUT;
    expect(matchesDaemonResult(method, tap, sent)).toBe(true);
    expect(matchesDaemonResult(method, tap, { ...sent, ui })).toBe(false);
    expect(matchesDaemonResult(method, { ...tap, app: "demo" }, { ...sent, ui })).toBe(true);
    expect(matchesDaemonResult(method, bound, target)).toBe(false);
    expect(matchesDaemonResult(method, bound, { ...target, ui })).toBe(true);
    const text = { ...bound, format: "text" } as const;
    const compact = {
      ...target,
      ui: {
        kind: "diff",
        baseSnapshotId: "snap_01",
        snapshotId: "snap_02",
        snapshotPath: "current.json",
        text: "diff: none\n",
      },
    };
    expect(matchesDaemonResult(method, text, compact)).toBe(true);
    expect(matchesDaemonResult(method, text, { ...target, ui })).toBe(false);
    expect(matchesDaemonResult(method, bound, compact)).toBe(false);
    expect(
      matchesDaemonResult(method, text, { ...target, ui: { ...ui, text: "diff: none" } }),
    ).toBe(false);
    let tree: JsonValue = { kind: "tap", count: 1 };
    for (let depth = 0; depth < 6000; depth++)
      tree = { kind: "sequence", children: [{ kind: "unknown" }, tree] };
    const changed = {
      "@4": { touch: null, gesture: { priority: "default", tree }, ext: { gesture: "host" } },
    };
    expect(matchesDaemonResult(method, bound, { ...target, ui: { ...ui, changed } })).toBe(true);
    const invalidDiffs: Record<string, JsonValue>[] = [
      {
        changed: {
          "@4": { gesture: { priority: "default", tree: { kind: "sequence", children: [] } } },
        },
      },
      { baseSnapshotId: ui.snapshotId },
      { added: { bad: 3 } },
      { added: { "@8": { index: 0 } } },
      { changed: { "@4": { parent: "bad" } } },
      { changed: { "@4": { parent: "@4" } } },
      { changed: { "@4": { parent: "@3" } } },
      { changed: { "@4": { parent: "@5" }, "@5": { parent: "@4" } } },
      { added: { "@8": { ...ui.added["@8"], parent: "@3" } } },
      { changed: { "@4": { index: "2" } } },
      { removed: ["@4"] },
      { removed: ["@9007199254740992"] },
      { changed: { "@9007199254740993": { index: 1 } } },
      { changed: { "@4": { parent: "@9007199254740993" } } },
      { changed: { "@4": { rootId: -1 } } },
      { added: { "@9007199254740993": ui.added["@8"] } },
      { added: { "@8": { ...ui.added["@8"], rootId: 0 } } },
      { changed: { "@4": { visibility: { kind: "blocked", byId: -7, byName: "View" } } } },
      { changed: { "@4": { touch: { blockerIds: [0, -2] } } } },
      { changed: { "@4": { className: null } } },
    ];
    for (const invalid of invalidDiffs) {
      expect(matchesDaemonResult(method, bound, { ...target, ui: { ...ui, ...invalid } })).toBe(
        false,
      );
    }
  });

  it("validates deep eval results without losing target or thread checks", () => {
    const params = { thread: "worker", target: "@1", code: "app", deadlineMs: 1 } as const;
    let value: JsonValue = 42;
    for (let i = 0; i < 5000; i++) value = [{ child: value }];
    const result = { thread: "worker", target: "@1", value };
    expect(isEvalValue({ value, handles: [] })).toBe(true);
    expect(isEvalValue({ value: [Number.NaN], handles: [] })).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, result)).toBe(true);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, { ...result, target: "@2" })).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.EVAL, params, { ...result, thread: "main" })).toBe(
      false,
    );
    const implicitThreadParams = {
      code: "1 + 2",
      runtime: "flutter",
      file: "query.dart",
      deadlineMs: 1,
    } as const;
    expect(
      matchesDaemonResult(DaemonMethod.EVAL, implicitThreadParams, { thread: "main", value: 3 }),
    ).toBe(true);
    expect(
      matchesDaemonResult(DaemonMethod.EVAL, implicitThreadParams, { thread: "worker", value: 3 }),
    ).toBe(true);
  });

  it("requires SDK-issued handles separately from the eval value", () => {
    const handle = "obj_0123456789abcdef0123456789abcdef";
    const value = { handle, type: "example" };
    expect(isEvalValue({ value, handles: [handle] })).toBe(true);
    expect(isEvalValue({ value, handles: [] })).toBe(true);
    expect(isEvalValue({ value })).toBe(false);
    expect(isEvalValue({ value, handles: ["invalid"] })).toBe(false);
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
      ref: "@13",
      location: { kind: "xml", resolution: "live", resource: "demo:layout/main" },
    };
    expect(matchesDaemonResult(DaemonMethod.LOCATE, { ref: 12 }, result)).toBe(false);
    expect(matchesDaemonResult(DaemonMethod.LOCATE, { ref: 13 }, result)).toBe(true);
  });

  it("keeps simulator addresses private to the SDK transport", () => {
    expectTypeOf<Extract<LocateResult["location"], { kind: "uiKitStack" }>>().toBeNever();
    const stack = { kind: "uiKitStack", resolution: "live", addresses: ["0x105feabc3"] };
    const result = { ref: "@1", location: stack };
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
      [SdkMethod.RUNTIME_RESOLVE]: {
        params: IosEvalResolveParamsSchema,
        result: IosEvalResolveResultSchema,
      },
      [SdkMethod.RUNTIME_EXECUTE]: { params: IosEvalExecuteParamsSchema, result: EvalValueSchema },
      [SdkMethod.RUNTIME_RELEASE]: {
        params: EvalReleaseParamsSchema,
        result: EvalReleaseResultSchema,
      },
      [SdkMethod.RUNTIME_FLUTTER_RESOLVE]: {
        params: FlutterEvalResolveRpcParamsSchema,
        result: FlutterEvalResolveResultSchema,
      },
      [SdkMethod.RUNTIME_FLUTTER_RELEASE]: {
        params: EvalReleaseParamsSchema,
        result: EvalReleaseResultSchema,
      },
      [SdkMethod.INPUT_TYPE]: { params: InputTypeParamsSchema, result: InputEditResultSchema },
      [SdkMethod.INPUT_FILL]: { params: InputFillParamsSchema, result: InputEditResultSchema },
      [SdkMethod.INPUT_PERFORM_EDITOR_ACTION]: {
        params: InputPerformEditorActionParamsSchema,
        result: InputEditResultSchema,
      },
      [SdkMethod.UI_LOCATE]: { params: UiLocateParamsSchema, result: UiLocateResultSchema },
      [SdkMethod.UI_GET_TREE]: { params: UiGetTreeParamsSchema, result: UiGetTreeResultSchema },
    } satisfies Record<RequestMethod, { params: Schema; result: Schema }>;

    const iosSession = { session: 1, bridgeModule: "MobileUseCore" };
    const unbound = { ...iosSession, pinId: "p1" };
    expect(isIosEvalResolveResult(false, iosSession)).toBe(false);
    expect(isIosEvalResolveResult(false, unbound)).toBe(true);
    expect(isIosEvalResolveResult(false, { ...unbound, pinId: 'p"1' })).toBe(false);
    expect(isIosEvalResolveResult(false, { ...unbound, address: "0x123" })).toBe(false);
    expect(isIosEvalResolveResult(true, unbound)).toBe(false);
    expect(
      isIosEvalResolveResult(true, {
        session: 1,
        bridgeModule: "MobileUseCore",
        pinId: "p1",
        address: "0x600001234560",
      }),
    ).toBe(true);
    expect(
      isIosEvalResolveResult(true, {
        session: 1,
        bridgeModule: "Invalid-Module",
        pinId: "p1",
        address: "0x600001234560",
      }),
    ).toBe(false);
    expect(isEvalReleaseResult({ released: true })).toBe(true);
    expect(
      isFlutterEvalResolveResult({
        vmServiceUri: "ws://127.0.0.1:8181/abc=/ws",
        isolateId: "isolates/123",
      }),
    ).toBe(false);
    expect(
      isFlutterEvalResolveResult({
        vmServiceUri: "ws://127.0.0.1:8181/abc=/ws",
        isolateId: "isolates/123",
        pinId: "pin_1",
      }),
    ).toBe(true);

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

  it("validates built-in node fields independently of custom metadata", () => {
    const result = (metadata: object) => ({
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
          ...metadata,
        },
      ],
    });
    const invalidFields = [
      { ios: { allowsHitTesting: 1 } },
      { flutter: { platformViewId: 1.5 } },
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
    for (const fields of invalidFields) expect(isUiGetTreeResult(result(fields))).toBe(false);
    expect(validateCompleteTree({ truncated: true })).toMatchObject({
      ok: false,
      code: "PROTOCOL_MISMATCH",
    });
    const incomplete = { ...result({ gesture: {} }), truncated: true };
    expect(validateCompleteTree(incomplete)).toMatchObject({ ok: false, code: "TIMEOUT" });
    const valid = result({
      ext: { touch: "custom", vendor: { children: [null, false, { value: 1 }] } },
      gesture: { priority: "default", tree: { kind: "unknown", children: ["opaque"] } },
    });
    expect(validateCompleteTree(valid)).toEqual({ ok: true, value: valid });
    expect(
      validateCompleteTree(result({ actionParams: { drag: { minimumDistance: -1 } } })),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("node 42 actionParams.drag.minimumDistance: Expected"),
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
      message: expect.stringContaining("node 42 hitPath.elements[1].coords: Expected"),
    });
  });

  it("accepts the SDK session only on the Flutter bridge", () => {
    const rpc = { target: { kind: "node", localId: 42 }, pinTtlMs: 1500 };
    const bridge = { ...rpc, session: 7 };
    expect(checkSchema(FlutterEvalResolveRpcParamsSchema, rpc)).toBe(true);
    expect(checkSchema(FlutterEvalResolveRpcParamsSchema, bridge)).toBe(false);
    expect(checkSchema(FlutterEvalResolveParamsSchema, rpc)).toBe(false);
    expect(checkSchema(FlutterEvalResolveParamsSchema, bridge)).toBe(true);
    expect(checkSchema(FlutterEvalResolveParamsSchema, { ...rpc, session: 0 })).toBe(false);
  });

  it("validates shared eval release params and results", () => {
    expect(checkSchema(EvalReleaseParamsSchema, { pinId: "pin_1" })).toBe(true);
    for (const invalid of [
      {},
      { pinId: "" },
      { pinId: 123 },
      { pinId: "pin_1", extra: true },
      null,
      "pin_1",
    ]) {
      expect(checkSchema(EvalReleaseParamsSchema, invalid)).toBe(false);
    }

    for (const valid of [{ released: true }, { released: false }]) {
      expect(checkSchema(EvalReleaseResultSchema, valid)).toBe(true);
      expect(isEvalReleaseResult(valid)).toBe(true);
    }
    for (const invalid of [
      {},
      { released: "true" },
      { released: 1 },
      { released: null },
      { released: true, extra: 1 },
      null,
      true,
    ]) {
      expect(checkSchema(EvalReleaseResultSchema, invalid)).toBe(false);
      expect(isEvalReleaseResult(invalid)).toBe(false);
    }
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
