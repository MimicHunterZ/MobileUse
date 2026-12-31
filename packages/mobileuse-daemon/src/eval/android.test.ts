import { duplexPair } from "node:stream";
import {
  PROTOCOL_VERSION,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, vi } from "vitest";
import type { ConnectedApp } from "../session/registry.ts";
import { executeAndroidEval } from "./android.ts";
import type { EvalControl } from "./control.ts";
import { wrapSnippet } from "./kotlin.ts";

const compileKotlin = vi.hoisted(() => vi.fn());
vi.mock("./kotlin.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./kotlin.ts")>();
  return { ...actual, compileKotlin };
});

function createConnectedAndroidApp(onEval: () => Promise<never>): {
  app: ConnectedApp;
  close: () => void;
} {
  const [daemonSide, sdkSide] = duplexPair();
  const daemonRpc = new RpcConnection(daemonSide);
  const sdkRpc = new RpcConnection(sdkSide);
  sdkRpc.onRequest(async (request) => {
    if (request.method === SdkMethod.RUNTIME_EVAL) {
      return await onEval();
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
