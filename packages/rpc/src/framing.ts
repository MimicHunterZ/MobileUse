import { MAX_FRAME_BYTES } from "@mimichunterz/mobileuse-protocol";
import { FrameDecoderFailedError, FrameTooLargeError, InvalidUtf8FrameError } from "./errors.ts";

const HEADER_BYTES = 4;
// Preserve a leading BOM for JSON.parse, just like Buffer.toString("utf8").
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeFrameText(payload: Uint8Array): string {
  try {
    return utf8.decode(payload);
  } catch (cause) {
    throw new InvalidUtf8FrameError(cause);
  }
}

/**
 * Encodes a UTF-8 JSON payload into a length-prefixed frame:
 * 4-byte Big-Endian unsigned length + payload bytes.
 */
export function encodeFrame(payload: Uint8Array | string, maxFrameBytes = MAX_FRAME_BYTES): Buffer {
  const length = typeof payload === "string" ? Buffer.byteLength(payload) : payload.byteLength;
  if (length > maxFrameBytes) throw new FrameTooLargeError(length, maxFrameBytes);
  const frame = Buffer.allocUnsafe(HEADER_BYTES + length);
  frame.writeUInt32BE(length, 0);
  if (typeof payload === "string") frame.write(payload, HEADER_BYTES, "utf8");
  else frame.set(payload, HEADER_BYTES);
  return frame;
}

type DecodeState =
  | { kind: "header"; used: number }
  | { kind: "body"; length: number; used: number; buffer: Buffer }
  | { kind: "failed"; cause: FrameTooLargeError };

/**
 * Streaming decoder for 4-byte Big-Endian length-prefixed frames.
 * Handles arbitrary chunk splits (partial headers/bodies) and coalesced frames.
 */
export class FrameDecoder {
  private readonly maxFrameBytes: number;
  private readonly header = Buffer.allocUnsafe(HEADER_BYTES);
  private state: DecodeState = { kind: "header", used: 0 };

  constructor(maxFrameBytes = MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes;
  }

  public push(chunk: Uint8Array): Buffer[] {
    if (this.state.kind === "failed") throw new FrameDecoderFailedError(this.state.cause);

    const frames: Buffer[] = [];
    let offset = 0;
    while (offset < chunk.byteLength) {
      if (this.state.kind === "header") {
        const count = Math.min(HEADER_BYTES - this.state.used, chunk.byteLength - offset);
        this.header.set(chunk.subarray(offset, offset + count), this.state.used);
        this.state.used += count;
        offset += count;
        if (this.state.used < HEADER_BYTES) break;

        const length = this.header.readUInt32BE(0);
        if (length > this.maxFrameBytes) {
          const cause = new FrameTooLargeError(length, this.maxFrameBytes);
          this.state = { kind: "failed", cause };
          throw cause;
        }
        const buffer = Buffer.allocUnsafe(Math.min(length, chunk.byteLength - offset));
        this.state = { kind: "body", length, used: 0, buffer };
      }

      const body = this.state;
      const count = Math.min(body.length - body.used, chunk.byteLength - offset);
      const needed = body.used + count;
      // Grow geometrically as bytes arrive. A header alone never reserves a full frame.
      if (needed > body.buffer.byteLength) {
        const capacity = Math.min(body.length, Math.max(needed, body.buffer.byteLength * 2));
        const next = Buffer.allocUnsafe(capacity);
        body.buffer.copy(next, 0, 0, body.used);
        body.buffer = next;
      }
      body.buffer.set(chunk.subarray(offset, offset + count), body.used);
      body.used = needed;
      offset += count;
      if (body.used === body.length) {
        frames.push(body.buffer);
        this.state = { kind: "header", used: 0 };
      }
    }

    return frames;
  }
}
