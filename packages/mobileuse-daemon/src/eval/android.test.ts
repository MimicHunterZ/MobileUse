import { duplexPair } from "node:stream";
import {
  type EvalValue,
  PROTOCOL_VERSION,
  type RpcRequest,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { type ConnectedApp, Registry } from "../session/registry.ts";
import { executeAndroidEval } from "./android.ts";
import type { EvalControl } from "./control.ts";
import { executeEval } from "./execute.ts";
import { wrapSnippet } from "./kotlin.ts";

const compileKotlin = vi.hoisted(() => vi.fn());
vi.mock("./kotlin.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./kotlin.ts")>();
  return { ...actual, compileKotlin };
});

type OnEval = (params: RpcRequest["params"]) => Promise<EvalValue>;

function createConnectedAndroidApp(onEval: OnEval): {
  app: ConnectedApp;
  close: () => void;
} {
  const [daemonSide, sdkSide] = duplexPair();
  const daemonRpc = new RpcConnection(daemonSide);
  const sdkRpc = new RpcConnection(sdkSide);
  sdkRpc.onRequest(async (request) => {
    if (request.method === SdkMethod.RUNTIME_EVAL) {
      return await onEval(request.params);
    }
    throw new RpcProtocolError("UNSUPPORTED", `Unexpected method ${request.method}`);
  });

  const hello: SessionHelloParams = {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.2", platform: "android" },
    app: { id: "com.example.app", name: "Example", version: "1.0", pid: 1234 },
    device: { osVersion: "15", model: "Pixel" },
    screen: { width: 1080, height: 2400, unit: "px", scale: 3, rotation: 0 },
    modules: [
      {
        name: SdkModule.RUNTIME.NAME,
        version: 1,
        methods: [SdkModule.RUNTIME.EVAL],
      },
    ],
    foreground: true,
  };

  return {
    app: {
      socketKey: "abstract:mobileuse-test",
      deviceId: "emulator-5554",
      appId: hello.app.id,
      pid: hello.app.pid,
      hello,
      foreground: true,
      connection: daemonRpc,
    },
    close() {
      daemonRpc.close();
      sdkRpc.close();
    },
  };
}

function createEvalControl(): EvalControl {
  return {
    deadline: Date.now() + 10_000,
    signal: new AbortController().signal,
    timeoutError: new RpcProtocolError("TIMEOUT", "Eval deadline exceeded"),
    isCurrentApp: () => true,
    onSent: vi.fn(),
  };
}

it("rewrites Snippet.kt frames on EVAL_FAILED while preserving RpcRemoteError and data", async () => {
  const code = 'import android.os.Build\n\nval x = call(self!!, "boom")';
  const { lineMap } = wrapSnippet(code, "/tmp/probe.kt");
  compileKotlin.mockResolvedValueOnce({ dex: ["ZGV4"], lineMap });

  const { app, close } = createConnectedAndroidApp(async () => {
    throw new RpcProtocolError(
      "EVAL_FAILED",
      `java.lang.IllegalStateException: Cannot access database\n  at com.example.Db.query(Db.kt:42)\n  at Snippet.kt:${lineMap.bodyRawStart}\n  at Snippet.kt:${lineMap.bodyRawEnd + 4}`,
      { execution: "failed" },
    );
  });

  try {
    const err = await executeAndroidEval(
      app,
      { kind: "unbound" },
      { code, file: "/tmp/probe.kt", thread: "main" },
      createEvalControl(),
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(RpcRemoteError);
    expect(err).toMatchObject({
      code: "EVAL_FAILED",
      data: { execution: "failed" },
      message:
        "java.lang.IllegalStateException: Cannot access database\n  at com.example.Db.query(Db.kt:42)\n  at probe.kt:3",
    });
    expect(compileKotlin).toHaveBeenCalledWith(
      code,
      expect.any(AbortSignal),
      undefined,
      "/tmp/probe.kt",
    );
  } finally {
    close();
  }
});

it("passes through non-EVAL_FAILED remote errors unchanged", async () => {
  const { lineMap } = wrapSnippet("42");
  compileKotlin.mockResolvedValueOnce({ dex: ["ZGV4"], lineMap });

  const { app, close } = createConnectedAndroidApp(async () => {
    throw new RpcProtocolError("STALE_REF", "Object collected at Snippet.kt:7", {
      execution: "not_started",
    });
  });

  try {
    await expect(
      executeAndroidEval(
        app,
        { kind: "unbound" },
        { code: "42", thread: "worker" },
        createEvalControl(),
      ),
    ).rejects.toMatchObject({
      code: "STALE_REF",
      message: "Object collected at Snippet.kt:7",
      data: { execution: "not_started" },
    });
  } finally {
    close();
  }
});

function setupScheduledEval(onEval: OnEval) {
  const { app, close } = createConnectedAndroidApp(onEval);
  onTestFinished(close);
  app.foreground = false;
  const registry = new Registry();
  registry.registerApp(app);
  const link = { scanApps: vi.fn(async () => []), suspendHeartbeat: vi.fn() };
  const locks = new LockManager();
  const device = app.deviceId;
  const signal = new AbortController().signal;
  const evaluate = (lock: string, target?: string) =>
    executeEval(
      locks,
      registry,
      link,
      {
        lock,
        code: "app",
        ...(target && { target }),
        deadlineMs: Date.now() + 5000,
      },
      5000,
      signal,
    );
  return { registry, link, locks, device, signal, evaluate, close };
}

it("keeps Android handle ownership through a lock change but discards it on SDK reconnection", async () => {
  const handle = "obj_0123456789abcdef0123456789abcdef";
  const other = "obj_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const value = [
    { handle, type: "Application" },
    { handle: other, type: "Record" },
  ];
  const onEval = vi.fn(async () => ({ value, handles: [handle] }));
  const { registry, link, locks, device, evaluate } = setupScheduledEval(onEval);
  const store = vi.spyOn(registry.snapshots, "snapshotStore");
  const first = locks.acquire(device);
  const compiled = { dex: ["ZGV4"], lineMap: wrapSnippet("app").lineMap };
  compileKotlin.mockResolvedValueOnce(compiled).mockResolvedValueOnce(compiled);
  expect(await evaluate(first.lockId)).toEqual({ thread: "worker", value });
  expect(link.scanApps).toHaveBeenCalledWith(device, expect.any(AbortSignal));

  locks.release(first);
  const next = locks.acquire(device);
  const stale = { code: "STALE_REF", data: { execution: "not_started" } };
  await expect(evaluate(next.lockId, other)).rejects.toMatchObject(stale);
  expect(await evaluate(next.lockId, handle)).toEqual({ target: handle, thread: "main", value });
  expect(onEval).toHaveBeenCalledTimes(2);
  expect(onEval).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: { kind: "object", handle } }),
  );

  const replacement = createConnectedAndroidApp(onEval);
  onTestFinished(replacement.close);
  registry.registerApp(replacement.app);
  await expect(evaluate(next.lockId, handle)).rejects.toMatchObject(stale);
  expect(onEval).toHaveBeenCalledTimes(2);
  expect(store).not.toHaveBeenCalled();
});

it("holds only the target device queue during evaluation and never replays a lost result", async () => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<EvalValue>();
  const onEval = vi.fn(() => {
    started.resolve();
    return result.promise;
  });
  const { locks, device, signal, evaluate, close } = setupScheduledEval(onEval);
  const { lockId: lock } = locks.acquire(device);
  const other = locks.acquire("other");
  compileKotlin.mockResolvedValueOnce({ dex: ["ZGV4"], lineMap: wrapSnippet("app").lineMap });
  const running = evaluate(lock);
  try {
    await Promise.race([started.promise, running]);
    const order: string[] = [];
    const same = locks.enqueueLocked({ lock }, signal, async () => order.push("same"));
    await locks.enqueueLocked({ lock: other.lockId }, signal, async () => order.push("other"));
    expect(order).toEqual(["other"]);
    close();
    await expect(running).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "unknown" },
    });
    await same;
    expect(order).toEqual(["other", "same"]);
    expect(onEval).toHaveBeenCalledTimes(1);
  } finally {
    result.resolve({ value: true, handles: [] });
  }
});

it.each([
  ["compilation", "STALE_REF", 0],
  ["execution", "DISCONNECTED", 1],
] as const)("classifies loss of a bound Android session during %s", async (phase, code, sends) => {
  const handle = "obj_0123456789abcdef0123456789abcdef";
  const control = createEvalControl();
  const onEval = vi.fn(async () => {
    close();
    return { value: 42, handles: [] };
  });
  const { app, close } = createConnectedAndroidApp(onEval);
  onTestFinished(close);
  compileKotlin.mockImplementationOnce(async () => {
    if (phase === "compilation") {
      close();
      throw new Error("compiler interrupted");
    }
    return { dex: ["ZGV4"], lineMap: wrapSnippet("self").lineMap };
  });
  await expect(
    executeAndroidEval(app, { kind: "object", handle }, { code: "self", thread: "main" }, control),
  ).rejects.toMatchObject({ code });
  expect(control.onSent).toHaveBeenCalledTimes(sends);
  expect(onEval).toHaveBeenCalledTimes(sends);
});
