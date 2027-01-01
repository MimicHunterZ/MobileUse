import { getEventListeners } from "node:events";
import { duplexPair } from "node:stream";
import { isRpcMessage } from "@mimichunterz/mobileuse-protocol";
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { encodeFrame, FrameTooLargeError, RpcCancelledError, RpcConnection } from "./index.ts";

function pair() {
  const [stream, peer] = duplexPair();
  const client = new RpcConnection(stream, { maxFrameBytes: 256 });
  const server = new RpcConnection(peer);
  onTestFinished(() => {
    client.close();
    server.close();
  });
  return { client, server, stream };
}

describe("outbound RPC requests", () => {
  it("does not infer a result from the type expected by the caller", () => {
    expectTypeOf<RpcConnection["request"]>().not.toExtend<(method: string) => Promise<string>>();
    expectTypeOf<RpcConnection["startRequest"]>().not.toExtend<
      (method: string) => { response: Promise<string> }
    >();
  });

  it("rejects invalid fields locally without disrupting other requests", async () => {
    const { client, server, stream } = pair();
    const pending = Promise.withResolvers<null>();
    const received: string[] = [];
    server.onRequest(({ method, timeoutMs }) => {
      received.push(method);
      return method === "first" ? pending.promise : (timeoutMs ?? null);
    });
    const first = client.request("first");
    const signal = new AbortController().signal;
    const onSent = vi.fn();
    const write = vi.spyOn(stream, "write");
    try {
      for (const timeoutMs of [-1, 1.5, NaN, Infinity, 2 ** 31]) {
        await expect(client.request("invalid", {}, { timeoutMs, signal, onSent })).rejects.toThrow(
          RangeError,
        );
      }
      expect(() => client.startRequest("")).toThrow(TypeError);
      expect(() => client.sendEvent("")).toThrow(TypeError);
      expect(() => client.sendCancel("")).toThrow(TypeError);
      expect(getEventListeners(signal, "abort")).toHaveLength(0);
      expect(onSent).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      await expect(client.request("disabled", {}, { timeoutMs: 0 })).resolves.toBeNull();
      await expect(client.request("max", {}, { timeoutMs: 0x7fff_ffff })).resolves.toBe(
        0x7fff_ffff,
      );
      expect(received).toEqual(["first", "disabled", "max"]);
    } finally {
      pending.resolve(null);
      await expect(first).resolves.toBeNull();
    }
  });

  it("rejects an invalid default before subscribing to the stream", () => {
    const [stream, peer] = duplexPair();
    try {
      expect(() => new RpcConnection(stream, { defaultTimeoutMs: 0.5 })).toThrow(RangeError);
      expect(stream.listenerCount("data")).toBe(0);
    } finally {
      stream.destroy();
      peer.destroy();
    }
  });

  it("removes the original abort listener when the options object is reused", async () => {
    const { client, server } = pair();
    server.onRequest(() => null);
    const first = new AbortController();
    const options = { signal: first.signal };
    const response = client.request("done", {}, options);
    expect(getEventListeners(first.signal, "abort")).toHaveLength(1);
    options.signal = new AbortController().signal;
    await response;
    expect(getEventListeners(first.signal, "abort")).toHaveLength(0);
  });

  it("keeps the remote result if a synchronous or asynchronous onSent fails", async () => {
    const { client, server } = pair();
    let executions = 0;
    server.onRequest(() => ++executions);
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failure = new Error("onSent failed");
      const onSent = vi.fn(() => {
        throw failure;
      });
      const options = { onSent };
      const first = client.startRequest("first", {}, options);
      expect(onSent).toHaveBeenCalledOnce();
      await expect(first.response).resolves.toBe(1);
      expect(onSent.mock.contexts[0]).toBe(options);
      await expect(
        client.request("second", {}, { onSent: () => Promise.reject(failure) }),
      ).resolves.toBe(2);
      expect(report).toHaveBeenCalledTimes(2);
      expect(executions).toBe(2);
    } finally {
      report.mockRestore();
    }
  });

  it("cleans up without notifying onSent when encoding fails", async () => {
    const { client, server } = pair();
    server.onRequest(() => true);
    const signal = new AbortController().signal;
    const onSent = vi.fn();
    await expect(
      client.request("large", { text: "x".repeat(256) }, { signal, onSent }),
    ).rejects.toBeInstanceOf(FrameTooLargeError);
    expect(onSent).not.toHaveBeenCalled();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
    await expect(client.request("next")).resolves.toBe(true);
  });

  it.each(["abort", "abort and throw", "close"])(
    "does not send a request or cancel frame on %s during encoding",
    async (mode) => {
      const { client, server, stream } = pair();
      const abort = new AbortController();
      const onSent = vi.fn();
      const write = vi.spyOn(stream, "write");
      const received: string[] = [];
      server.onRequest(({ method }) => {
        received.push(method);
        return true;
      });
      const failure = new Error("encoding failed");
      const params = {
        get key() {
          if (mode === "close") client.close();
          else abort.abort();
          if (mode === "abort and throw") throw failure;
          return "value";
        },
      };
      const response = client.request("run", params, { signal: abort.signal, onSent });
      if (mode === "abort") await expect(response).rejects.toBeInstanceOf(RpcCancelledError);
      if (mode === "abort and throw") await expect(response).rejects.toBe(failure);
      if (mode === "close") await expect(response).rejects.toMatchObject({ code: "DISCONNECTED" });
      expect(write).not.toHaveBeenCalled();
      expect(onSent).not.toHaveBeenCalled();
      expect(getEventListeners(abort.signal, "abort")).toHaveLength(0);
      if (mode !== "close") {
        await expect(client.request("next")).resolves.toBe(true);
        expect(received).toEqual(["next"]);
      }
    },
  );

  it("skips an event when encoding its params closes the connection", () => {
    const { client, stream } = pair();
    const write = vi.spyOn(stream, "write");
    client.sendEvent("event", {
      get key() {
        client.close();
        return "value";
      },
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("registers the request before a stream can respond synchronously", async () => {
    const { client, stream } = pair();
    vi.spyOn(stream, "write").mockImplementationOnce((frame: Buffer) => {
      const request: unknown = JSON.parse(frame.subarray(4).toString("utf8"));
      if (!isRpcMessage(request) || !("id" in request)) throw new Error("Expected a request ID");
      stream.emit("data", encodeFrame(JSON.stringify({ id: request.id, result: true })));
      return true;
    });
    await expect(client.request("run", {}, { timeoutMs: 100 })).resolves.toBe(true);
  });

  it("does not abandon the pending rejection if write closes the connection and then throws", async () => {
    const { client, stream } = pair();
    const onSent = vi.fn();
    vi.spyOn(stream, "write").mockImplementationOnce(() => {
      client.close();
      throw new Error("write failed");
    });
    await expect(client.request("run", {}, { onSent })).rejects.toMatchObject({
      code: "DISCONNECTED",
    });
    expect(onSent).not.toHaveBeenCalled();
  });

  it("settles the original cancellation even if writing its cancel frame fails", async () => {
    const { client, stream } = pair();
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, client.closedSignal]);
    const response = client.request("cancel", {}, { signal });
    const failure = new Error("write failed");
    vi.spyOn(stream, "write").mockImplementationOnce(() => {
      throw failure;
    });
    abort.abort();
    await expect(response).rejects.toBeInstanceOf(RpcCancelledError);
    expect(client.closedSignal.reason).toMatchObject({ code: "DISCONNECTED", cause: failure });
  });

  it.each(["response", "closed", "failed write", "cancelled", "timeout"])(
    "disposes outbound listeners and timers synchronously on %s",
    async (outcome) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const { client, stream } = pair();
        const baseline = vi.getTimerCount();
        const controller = new AbortController();
        const { signal } = controller;
        const options = { timeoutMs: 10, signal };
        if (outcome === "failed write") {
          vi.spyOn(stream, "write").mockImplementationOnce(() => {
            throw new Error("failed write");
          });
          expect(() => client.startRequest("run", {}, options)).toThrow("failed write");
        } else {
          const { requestId, response } = client.startRequest("run", {}, options);
          expect(getEventListeners(signal, "abort")).toHaveLength(1);
          expect(vi.getTimerCount()).toBe(baseline + 1);
          if (outcome === "response") {
            stream.emit("data", encodeFrame(JSON.stringify({ id: requestId, result: null })));
          } else if (outcome === "closed") client.close();
          else if (outcome === "cancelled") controller.abort();
          else vi.advanceTimersByTime(10);
          expect(getEventListeners(signal, "abort")).toHaveLength(0);
          expect(vi.getTimerCount()).toBe(baseline);
          if (outcome === "response") await expect(response).resolves.toBeNull();
          else if (outcome === "cancelled")
            await expect(response).rejects.toBeInstanceOf(RpcCancelledError);
          else
            await expect(response).rejects.toMatchObject({
              code: outcome === "timeout" ? "TIMEOUT" : "DISCONNECTED",
            });
        }
        expect(getEventListeners(signal, "abort")).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(baseline);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
