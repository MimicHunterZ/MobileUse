import { Duplex, duplexPair } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  encodeFrame,
  FrameDecoder,
  FrameTooLargeError,
  RpcCancelledError,
  RpcConnection,
  RpcProtocolError,
} from "./index.ts";

/** Creates a pair of connected in-memory Duplex streams. */
function createMemoryPair(): [Duplex, Duplex] {
  const a = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      if (!b.destroyed) {
        b.push(Buffer.from(chunk));
      }
      cb();
    },
    destroy(err, cb) {
      if (!b.destroyed) {
        b.push(null);
      }
      cb(err);
    },
  });

  const b = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      if (!a.destroyed) {
        a.push(Buffer.from(chunk));
      }
      cb();
    },
    destroy(err, cb) {
      if (!a.destroyed) {
        a.push(null);
      }
      cb(err);
    },
  });

  return [a, b];
}

describe("@mimichunterz/mobileuse-rpc framing", () => {
  it("decodes coalesced and byte-by-byte fragmented frames", () => {
    const f1 = encodeFrame('{"id":"1","method":"ui.getTree"}');
    const f2 = encodeFrame('{"id":"1","result":null}');
    const combined = Buffer.concat([f1, f2]);

    const decoder = new FrameDecoder();
    const out: string[] = [];
    for (let i = 0; i < combined.byteLength; i++) {
      const frames = decoder.push(combined.subarray(i, i + 1));
      for (const frame of frames) {
        out.push(frame.toString("utf8"));
      }
    }

    expect(out).toEqual(['{"id":"1","method":"ui.getTree"}', '{"id":"1","result":null}']);
  });

  it("rejects frames exceeding maxFrameBytes on encode and decode", () => {
    expect(() => encodeFrame("12345", 4)).toThrow(FrameTooLargeError);

    const oversizedHeader = Buffer.alloc(4);
    oversizedHeader.writeUInt32BE(1024, 0);
    const decoder = new FrameDecoder(512);
    expect(() => decoder.push(oversizedHeader)).toThrow(FrameTooLargeError);
  });
});

describe("@mimichunterz/mobileuse-rpc RpcConnection", () => {
  it("handles request/response including null result and structured errors", async () => {
    const [s1, s2] = createMemoryPair();
    const client = new RpcConnection(s1);
    const server = new RpcConnection(s2);

    server.onRequest(async (req) => {
      if (req.method === "echo") {
        return { echoed: req.params ?? {} };
      }
      if (req.method === "void") {
        return null;
      }
      throw new RpcProtocolError("NOT_FOUND", "missing node", { kind: "node" });
    });

    const echoed = await client.request("echo", { hello: "world" });
    expect(echoed).toEqual({ echoed: { hello: "world" } });

    const nullResult = await client.request("void");
    expect(nullResult).toBeNull();

    await expect(client.request("missing")).rejects.toMatchObject({
      name: "RpcRemoteError",
      code: "NOT_FOUND",
      data: { kind: "node" },
    });

    client.close();
    server.close();
  });

  it("acknowledges flushed replies and skips a cancelled buffered reply", async () => {
    const [stream, peer] = duplexPair();
    const client = new RpcConnection(stream);
    const server = new RpcConnection(peer);
    const sent: string[] = [];
    server.onRequest(({ method }, _signal, reply) => {
      reply.onFinish = (written) => {
        if (written) sent.push(method);
      };
      return true;
    });
    try {
      peer.cork();
      const abort = new AbortController();
      const first = client.request("cancel", {}, { signal: abort.signal });
      const next = client.request("next");
      await setImmediate();
      const buffered = peer.writableLength;
      const beforeFlush = [...sent];
      abort.abort();
      await expect(first).rejects.toBeInstanceOf(RpcCancelledError);
      await setImmediate();
      peer.uncork();
      await expect(next).resolves.toBe(true);
      await setImmediate();
      expect(buffered).toBeGreaterThan(0);
      expect(beforeFlush).toEqual([]);
      expect(sent).toEqual(["next"]);
    } finally {
      client.close();
      server.close();
    }
  });

  it("acknowledges only a full response and preserves the receipt when it exceeds the frame", async () => {
    const [stream, peer] = duplexPair();
    const client = new RpcConnection(stream);
    const server = new RpcConnection(peer, { maxFrameBytes: 256 });
    const sent: string[] = [];
    server.onRequest(({ method }, _signal, reply) => {
      reply.onFinish = (written) => {
        if (written) sent.push(method);
      };
      reply.onFrameTooLarge = () => ({ delivery: "sent", ui: { kind: "unavailable" } });
      return { delivery: "sent", ui: method === "large" ? "界面".repeat(256) : "ok" };
    });
    try {
      await expect(client.request("large")).resolves.toEqual({
        delivery: "sent",
        ui: { kind: "unavailable" },
      });
      await expect(client.request("next")).resolves.toMatchObject({ ui: "ok" });
      expect(sent).toEqual(["next"]);
    } finally {
      client.close();
      server.close();
    }
  });

  it("reports oversized diagnostics without losing the execution receipt or the connection", async () => {
    const [stream, peer] = duplexPair();
    const client = new RpcConnection(stream);
    const server = new RpcConnection(peer, { maxFrameBytes: 256 });
    server.onRequest(({ method }) => {
      if (method === "ready") return true;
      throw new RpcProtocolError("COMPILE_ERROR", "编译".repeat(256), { execution: "not_started" });
    });
    try {
      await expect(client.request("diagnostics")).rejects.toMatchObject({
        code: "COMPILE_ERROR",
        message: expect.stringContaining("exceeds limit"),
        data: { execution: "not_started" },
      });
      await expect(client.request("ready")).resolves.toBe(true);
    } finally {
      client.close();
      server.close();
    }
  });

  it("assigns a fresh UUID and ignores a cancelled request's queued response", async () => {
    const [stream, peer] = duplexPair();
    const client = new RpcConnection(stream);
    const server = new RpcConnection(peer);
    server.onRequest((request) => ({ id: request.id, method: request.method }));
    try {
      const controller = new AbortController();
      stream.pause();
      const first = client.startRequest("first", {}, { signal: controller.signal });
      await setImmediate();
      expect(stream.readableLength).toBeGreaterThan(0);
      controller.abort();
      await expect(first.response).rejects.toMatchObject({ requestId: first.requestId });

      const second = client.startRequest("second");
      stream.resume();
      await expect(second.response).resolves.toEqual({ id: second.requestId, method: "second" });
      expect(second.requestId).not.toBe(first.requestId);
      for (const id of [first.requestId, second.requestId]) {
        expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
      }
    } finally {
      client.close();
      server.close();
    }
  });

  it("propagates cancel on AbortSignal and timeoutMs", async () => {
    const [s1, s2] = createMemoryPair();
    const client = new RpcConnection(s1);
    const server = new RpcConnection(s2);

    const abortedReasons: string[] = [];

    server.onRequest(
      (req, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            abortedReasons.push(req.method);
            reject(new Error("aborted"));
          });
        }),
    );

    const ac = new AbortController();
    const p1 = client.request("slow.abort", {}, { signal: ac.signal, timeoutMs: 5000 });
    setTimeout(() => ac.abort(), 15);
    await expect(p1).rejects.toBeInstanceOf(RpcCancelledError);

    const p2 = client.request("slow.timeout", {}, { timeoutMs: 30 });
    await expect(p2).rejects.toMatchObject({ code: "TIMEOUT" });

    // Wait a tick for cancel frames to arrive on server
    await new Promise((r) => setTimeout(r, 20));
    expect(abortedReasons).toEqual(["slow.abort", "slow.timeout"]);

    client.close();
    server.close();
  });

  it("pauses an outstanding ping and restarts heartbeat checks on resume", async () => {
    const [stream, peer] = createMemoryPair();
    const heartbeat = { intervalMs: 25, timeoutMs: 60 };
    const client = new RpcConnection(stream, { heartbeat });
    try {
      await new Promise<void>((resolve) => peer.once("data", () => resolve()));
      client.setHeartbeat(undefined);
      await new Promise((resolve) => setTimeout(resolve, 140));
      expect(client.isClosed).toBe(false);
      client.setHeartbeat(heartbeat);
      await new Promise<void>((resolve) =>
        client.closedSignal.addEventListener("abort", () => resolve(), { once: true }),
      );
      expect(client.closedSignal.reason).toMatchObject({ code: "DISCONNECTED" });
    } finally {
      client.close();
      peer.destroy();
    }
  });

  it("keeps connection alive with ping/pong and closes when peer stops responding", async () => {
    const [s1, s2] = createMemoryPair();
    const client = new RpcConnection(s1, {
      heartbeat: { intervalMs: 25, timeoutMs: 60 },
    });
    const server = new RpcConnection(s2);

    await new Promise((r) => setTimeout(r, 80));
    expect(client.isClosed).toBe(false);

    // Silence server by detaching its handlers without closing socket (simulates half-open TCP)
    s2.removeAllListeners("data");

    await new Promise((r) => setTimeout(r, 140));
    expect(client.isClosed).toBe(true);

    server.close();
  });
});
