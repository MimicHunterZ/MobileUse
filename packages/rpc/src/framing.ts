import { MAX_FRAME_BYTES } from "@mimichunterz/mobileuse-protocol";
import { FrameTooLargeError } from "./errors.ts";

const HEADER_BYTES = 4;

/**
 * Encodes a UTF-8 JSON payload into a length-prefixed frame:
 * 4-byte Big-Endian unsigned length + payload bytes.
 */
export function encodeFrame(payload: Uint8Array | string, maxFrameBytes = MAX_FRAME_BYTES): Buffer {
  const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload);
  if (body.byteLength > maxFrameBytes) {
    throw new FrameTooLargeError(body.byteLength, maxFrameBytes);
  }
  const frame = Buffer.allocUnsafe(HEADER_BYTES + body.byteLength);
  frame.writeUInt32BE(body.byteLength, 0);
  body.copy(frame, HEADER_BYTES);
  return frame;
}

/**
 * Streaming decoder for 4-byte Big-Endian length-prefixed frames.
 * Handles arbitrary chunk splits (partial headers/bodies) and coalesced frames.
 */
export class FrameDecoder {
  private readonly maxFrameBytes: number;
  private buffer: Buffer = Buffer.alloc(0);
  private expectedLength: number | null = null;
  private failed = false;

  constructor(maxFrameBytes = MAX_FRAME_BYTES) {
    this.maxFrameBytes = maxFrameBytes;
  }

  public push(chunk: Uint8Array): Buffer[] {
    if (this.failed) {
      throw new Error("FrameDecoder is in a failed state after a framing error");
    }
    if (chunk.byteLength === 0) {
      return [];
    }

    this.buffer =
      this.buffer.byteLength === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.buffer, Buffer.from(chunk)]);

    const frames: Buffer[] = [];

    while (true) {
      if (this.expectedLength === null) {
        if (this.buffer.byteLength < HEADER_BYTES) {
          break;
        }
        const len = this.buffer.readUInt32BE(0);
        if (len > this.maxFrameBytes) {
          this.failed = true;
          this.buffer = Buffer.alloc(0);
          throw new FrameTooLargeError(len, this.maxFrameBytes);
        }
        this.expectedLength = len;
        this.buffer = this.buffer.subarray(HEADER_BYTES);
      }

      if (this.buffer.byteLength < this.expectedLength) {
        break;
      }

      const payload = Buffer.from(this.buffer.subarray(0, this.expectedLength));
      this.buffer = this.buffer.subarray(this.expectedLength);
      this.expectedLength = null;
      frames.push(payload);
    }

    return frames;
  }
}
