import { duplexPair } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  encodeFrame,
  FrameDecoder,
  FrameDecoderFailedError,
  FrameTooLargeError,
  InvalidUtf8FrameError,
  RpcConnection,
} from "./index.ts";

describe("RPC frame boundaries", () => {
  it("owns the bytes across every split, including empty and coalesced frames", () => {
    const payloads = ["", "界面", "", "abc", ""];
    const wire = Buffer.concat(payloads.map((text) => encodeFrame(text, 6)));
    for (let split = 0; split <= wire.length; split++) {
      const decoder = new FrameDecoder(6);
      const bytes = Uint8Array.from(wire);
      const first = decoder.push(bytes.subarray(0, split));
      bytes.fill(0xff, 0, split);
      const last = decoder.push(bytes.subarray(split));
      bytes.fill(0xff);
      expect([...first, ...last].map((frame) => frame.toString("utf8"))).toEqual(payloads);
    }
  });

  it("rejects an oversized split header before receiving the body and stays failed", () => {
    const decoder = new FrameDecoder(5);
    const header = encodeFrame("界面").subarray(0, 4);
    expect(decoder.push(header.subarray(0, 3))).toEqual([]);
    expect(() => decoder.push(header.subarray(3))).toThrow(FrameTooLargeError);
    expect(() => decoder.push(encodeFrame("ok"))).toThrow(FrameDecoderFailedError);
    expect(() => decoder.push(Buffer.alloc(0))).toThrow(
      expect.objectContaining({ cause: expect.any(FrameTooLargeError) }),
    );
  });

  it("bounds cumulative buffer allocation for a fragmented payload", () => {
    const payload = Buffer.alloc(128 * 1024, 42);
    const wire = encodeFrame(payload);
    const decoder = new FrameDecoder();
    const frames: Buffer[] = [];
    const concat = vi.spyOn(Buffer, "concat");
    const alloc = vi.spyOn(Buffer, "allocUnsafe");
    try {
      decoder.push(wire.subarray(0, 4));
      expect(alloc).not.toHaveBeenCalledWith(payload.length);
      for (let offset = 4; offset < wire.length; offset += 1024) {
        frames.push(...decoder.push(wire.subarray(offset, offset + 1024)));
      }
      const allocated = [...concat.mock.results, ...alloc.mock.results].reduce(
        (sum, result) => sum + (result.type === "return" ? result.value.byteLength : 0),
        0,
      );
      expect(allocated).toBeLessThanOrEqual(4 * payload.byteLength);
    } finally {
      alloc.mockRestore();
      concat.mockRestore();
    }
    expect(frames).toHaveLength(1);
    expect(frames[0]?.equals(payload)).toBe(true);
  });

  it("delivers a valid replacement character but rejects malformed UTF-8 before dispatch", async () => {
    const [stream, peer] = duplexPair();
    const errors: Error[] = [];
    const events: string[] = [];
    const rpc = new RpcConnection(stream, {
      onProtocolError: (error) => {
        errors.push(error);
      },
    });
    rpc.onEvent(({ method }) => {
      events.push(method);
    });
    try {
      const invalid = Buffer.concat([
        Buffer.from('{"method":"'),
        Buffer.of(0xff),
        Buffer.from('"}'),
      ]);
      peer.write(Buffer.concat([encodeFrame('{"method":"\uFFFD"}'), encodeFrame(invalid)]));
      await setImmediate();
      expect(events).toEqual(["\uFFFD"]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(InvalidUtf8FrameError);
      expect(errors[0]?.cause).toBeInstanceOf(TypeError);
      expect(rpc.isClosed).toBe(true);
    } finally {
      rpc.close();
      peer.destroy();
    }
  });
});
