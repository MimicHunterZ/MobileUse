import { getEventListeners } from "node:events";
import { duplexPair } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  encodeFrame,
  FrameTooLargeError,
  InvalidJsonFrameError,
  InvalidRpcMessageError,
  RpcConnection,
  RpcProtocolError,
} from "./index.ts";

function batch(...messages: object[]): Buffer {
  return Buffer.concat(messages.map((message) => encodeFrame(JSON.stringify(message))));
}

describe("RPC inbound lifecycle", () => {
  it("preserves the first protocol failure when an observer closes the connection again", async () => {
    const [stream, peer] = duplexPair();
    const calls: string[] = [];
    let error: Error | undefined;
    let closed: Error | undefined;
    const rpc = new RpcConnection(stream, {
      onProtocolError(reason) {
        calls.push("protocol");
        error = reason;
        rpc.close();
      },
      onClose(reason) {
        calls.push("close");
        closed = reason;
      },
    });
    try {
      const pending = rpc.request("wait").catch((cause: unknown) => cause);
      peer.write(encodeFrame("{"));
      await setImmediate();
      expect(calls).toEqual(["protocol", "close"]);
      expect(error).toBeInstanceOf(InvalidJsonFrameError);
      expect(closed).toBe(error);
      const reason: unknown = rpc.closedSignal.reason;
      expect(reason).toBeInstanceOf(RpcProtocolError);
      if (reason instanceof RpcProtocolError) expect(reason.cause).toBe(error);
      expect(await pending).toBe(reason);
    } finally {
      rpc.close();
      peer.destroy();
    }
  });

  it.each(["sent", "oversized", "cancelled"])(
    "releases the reply write listener when %s",
    async (mode) => {
      const [stream, peer] = duplexPair();
      const client = new RpcConnection(stream);
      const server = new RpcConnection(peer, { maxFrameBytes: 256 });
      const finished: boolean[] = [];
      const signals: AbortSignal[] = [];
      server.onRequest((_req, signal, reply) => {
        signals.push(signal);
        reply.onFinish = (sent) => {
          finished.push(sent);
        };
        reply.onFrameTooLarge = () => "fallback";
        return mode === "oversized" ? "x".repeat(512) : "ok";
      });
      try {
        const abort = new AbortController();
        if (mode === "cancelled") peer.cork();
        const pending = client.request(mode, {}, { signal: abort.signal });
        if (mode === "cancelled") {
          await setImmediate();
          expect(peer.writableLength).toBeGreaterThan(0);
          expect(signals.map((signal) => getEventListeners(signal, "abort").length)).toEqual([1]);
          abort.abort();
          await expect(pending).rejects.toMatchObject({ name: "RpcCancelledError" });
        } else {
          await expect(pending).resolves.toBe(mode === "oversized" ? "fallback" : "ok");
        }
        await setImmediate();
        expect(finished).toEqual([mode === "sent"]);
        expect(signals.map((signal) => getEventListeners(signal, "abort").length)).toEqual([0]);
      } finally {
        client.close();
        server.close();
      }
    },
  );

  it("honors the first flush result when a stream acknowledges synchronously and then throws", async () => {
    const [stream, peer] = duplexPair();
    const server = new RpcConnection(stream);
    try {
      const finished = Promise.withResolvers<boolean>();
      server.onRequest((_request, _signal, reply) => {
        reply.onFinish = finished.resolve;
        return "ok";
      });
      const write = vi
        .spyOn(stream, "write")
        .mockImplementationOnce((_frame, callback: unknown) => {
          if (typeof callback !== "function") throw new Error("Expected a write callback");
          callback();
          throw new Error("failed after acknowledging the frame");
        });
      stream.emit("data", batch({ id: "r", method: "run" }));
      await expect(finished.promise).resolves.toBe(true);
      expect(write).toHaveBeenCalledOnce();
      expect(server.isClosed).toBe(false);
    } finally {
      server.close();
      peer.destroy();
    }
  });

  it("stops dispatching listeners and coalesced frames on synchronous close", async () => {
    const [stream, peer] = duplexPair();
    const rpc = new RpcConnection(stream);
    const calls: string[] = [];
    rpc.onEvent(({ method }) => {
      calls.push(method);
      rpc.close();
    });
    rpc.onEvent(() => {
      calls.push("second listener");
    });
    rpc.onRequest(({ method }) => {
      calls.push(method);
      return null;
    });
    try {
      peer.write(batch({ method: "stop" }, { method: "later" }, { method: "run", id: "1" }));
      await setImmediate();
      expect(calls).toEqual(["stop"]);
    } finally {
      rpc.close();
      peer.destroy();
    }
  });

  it("keeps a replacement request cancellable after its cancelled predecessor finishes", async () => {
    const [stream, peer] = duplexPair();
    const rpc = new RpcConnection(stream);
    const first = Promise.withResolvers<null>();
    const second = Promise.withResolvers<null>();
    const cancelled: string[] = [];
    rpc.onRequest(({ method }, signal) => {
      signal.addEventListener("abort", () => cancelled.push(method));
      return method === "first" ? first.promise : second.promise;
    });
    try {
      peer.write(batch({ method: "first", id: "r" }, { id: "r" }, { method: "next", id: "r" }));
      await setImmediate();
      expect(cancelled).toEqual(["first"]);
      first.resolve(null);
      await setImmediate();
      peer.write(batch({ id: "r" }));
      await setImmediate();
      expect(cancelled).toEqual(["first", "next"]);
      expect(rpc.isClosed).toBe(false);
    } finally {
      rpc.close();
      first.resolve(null);
      second.resolve(null);
      peer.destroy();
    }
  });

  it("rejects a duplicate active ID before it can replace its owner's signal", async () => {
    const [stream, peer] = duplexPair();
    const rpc = new RpcConnection(stream);
    const signals: AbortSignal[] = [];
    rpc.onRequest((_request, signal) => {
      signals.push(signal);
      return null;
    });
    try {
      peer.write(batch({ method: "one", id: "r" }, { method: "two", id: "r" }));
      await setImmediate();
      expect(signals).toHaveLength(1);
      expect(signals[0]?.aborted).toBe(true);
      expect(rpc.closedSignal.reason).toMatchObject({ code: "PROTOCOL_MISMATCH" });
    } finally {
      rpc.close();
      peer.destroy();
    }
  });

  it.each([
    ["{", InvalidJsonFrameError],
    ['{"method":""}', InvalidRpcMessageError],
  ] as const)(
    "preserves the protocol error and disconnect cause for %s",
    async (text, errorType) => {
      const [stream, peer] = duplexPair();
      const onProtocolError = vi.fn<(error: Error) => void>();
      const onClose = vi.fn<(reason?: Error) => void>();
      const rpc = new RpcConnection(stream, { onProtocolError, onClose });
      try {
        const combined = AbortSignal.any([new AbortController().signal, rpc.closedSignal]);
        const pending = [{}, { signal: rpc.closedSignal }, { signal: combined }].map((options) =>
          rpc.request("wait", {}, options).catch((error: unknown) => error),
        );
        peer.write(encodeFrame(text));
        await setImmediate();
        expect(onProtocolError).toHaveBeenCalledOnce();
        const error = onProtocolError.mock.calls[0]?.[0];
        expect(error).toBeInstanceOf(errorType);
        if (error instanceof InvalidJsonFrameError) {
          expect(error.cause).toBeInstanceOf(SyntaxError);
          expect(error.cause).toHaveProperty("stack", expect.stringContaining("JSON.parse"));
        }
        expect(onClose.mock.calls[0]?.[0]).toBe(error);
        const reason: unknown = rpc.closedSignal.reason;
        expect(reason).toBeInstanceOf(RpcProtocolError);
        expect(reason).toMatchObject({ code: "DISCONNECTED" });
        if (reason instanceof RpcProtocolError) expect(reason.cause).toBe(error);
        for (const rejection of await Promise.all(pending)) expect(rejection).toBe(reason);
        expect(getEventListeners(combined, "abort")).toHaveLength(0);
      } finally {
        rpc.close();
        peer.destroy();
      }
    },
  );

  it("isolates throwing and rejecting observers without changing delivery or cleanup", async () => {
    const [stream, peer] = duplexPair();
    const client = new RpcConnection(stream);
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = () => {
      throw new Error("observer failed");
    };
    const server = new RpcConnection(peer, { onProtocolError: fail, onClose: async () => fail() });
    const delivered: string[] = [];
    server.onEvent(fail);
    server.onEvent(({ method }) => {
      delivered.push(method);
    });
    server.onRequest(({ method }, _signal, reply) => {
      reply.onFinish = (sent) => {
        if (sent) delivered.push(method);
        if (method === "sync") fail();
        return Promise.reject(new Error("observer rejected"));
      };
      return method;
    });
    try {
      client.sendEvent("event");
      await expect(client.request("sync")).resolves.toBe("sync");
      await expect(client.request("async")).resolves.toBe("async");
      await setImmediate();
      expect(delivered).toEqual(["event", "sync", "async"]);
      expect(report).toHaveBeenCalledTimes(3);
      stream.write(encodeFrame("{"));
      await setImmediate();
      expect(server.isClosed).toBe(true);
      expect(report).toHaveBeenCalledTimes(5);
    } finally {
      client.close();
      server.close();
      report.mockRestore();
    }
  });

  it("validates heartbeat options before binding or replacing timers", () => {
    const [stream, peer] = duplexPair();
    vi.useFakeTimers();
    try {
      const invalid = { intervalMs: 0, timeoutMs: 100 };
      expect(() => new RpcConnection(stream, { heartbeat: invalid })).toThrow(RangeError);
      expect(stream.listenerCount("data")).toBe(0);
      const heartbeat = { intervalMs: 5, timeoutMs: 10 };
      const rpc = new RpcConnection(stream, { heartbeat });
      heartbeat.timeoutMs = 1000;
      expect(() => rpc.setHeartbeat({ intervalMs: 5, timeoutMs: 1.5 })).toThrow(RangeError);
      vi.advanceTimersByTime(15);
      expect(rpc.isClosed).toBe(true);
    } finally {
      vi.useRealTimers();
      stream.destroy();
      peer.destroy();
    }
  });

  it("closes the connection when an internal heartbeat cannot be written", () => {
    const [stream, peer] = duplexPair();
    vi.useFakeTimers();
    const rpc = new RpcConnection(stream, {
      heartbeat: { intervalMs: 5, timeoutMs: 10 },
      maxFrameBytes: 1,
    });
    try {
      vi.advanceTimersByTime(5);
      expect(rpc.closedSignal.reason).toMatchObject({
        code: "DISCONNECTED",
        cause: expect.any(FrameTooLargeError),
      });
    } finally {
      rpc.close();
      vi.useRealTimers();
      peer.destroy();
    }
  });
});
