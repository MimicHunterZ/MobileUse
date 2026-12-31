import { RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, vi } from "vitest";
import type { ConnectedApp } from "../session/registry.ts";
import { executeAndroidEval } from "./android.ts";
import type { EvalControl } from "./control.ts";

const compileKotlin = vi.hoisted(() => vi.fn());
vi.mock("./kotlin.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./kotlin.ts")>();
  return { ...actual, compileKotlin };
});

function fakeApp(request: ReturnType<typeof vi.fn>): ConnectedApp {
  return {
    connection: {
      isClosed: false,
      closedSignal: new AbortController().signal,
      request,
      close: vi.fn(),
    },
    hello: { sdk: { platform: "android" } },
  } as unknown as ConnectedApp;
}

function fakeControl(): EvalControl {
  return {
    deadline: Date.now() + 10_000,
    signal: new AbortController().signal,
    timeoutError: new Error("timeout") as never,
    isCurrentApp: () => true,
    onSent: vi.fn(),
  };
}

it("rewrites Snippet.kt frames on EVAL_FAILED while preserving RpcRemoteError and data", async () => {
  const { wrapSnippet } = await import("./kotlin.ts");
  const code = 'import android.os.Build\n\nval x = call(self!!, "boom")';
  const { lineMap } = wrapSnippet(code, "/tmp/probe.kt");
  compileKotlin.mockResolvedValueOnce({ dex: ["ZGV4"], lineMap });

  const request = vi
    .fn()
    .mockRejectedValueOnce(
      new RpcRemoteError(
        "EVAL_FAILED",
        `java.lang.IllegalStateException: Cannot access database\n  at com.example.Db.query(Db.kt:42)\n  at Snippet.kt:${lineMap.bodyRawStart}`,
        { execution: "failed" },
      ),
    );

  const err = await executeAndroidEval(
    fakeApp(request),
    { kind: "unbound" },
    { code, file: "/tmp/probe.kt", thread: "main" },
    fakeControl(),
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
});

it("passes through non-EVAL_FAILED remote errors unchanged", async () => {
  const { wrapSnippet } = await import("./kotlin.ts");
  const { lineMap } = wrapSnippet("42");
  compileKotlin.mockResolvedValueOnce({ dex: ["ZGV4"], lineMap });

  const remote = new RpcRemoteError("STALE_REF", "Object collected at Snippet.kt:7", {
    execution: "not_started",
  });
  const request = vi.fn().mockRejectedValueOnce(remote);

  await expect(
    executeAndroidEval(
      fakeApp(request),
      { kind: "unbound" },
      { code: "42", thread: "worker" },
      fakeControl(),
    ),
  ).rejects.toBe(remote);
});
