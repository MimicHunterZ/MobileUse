import { addAbortListener } from "node:events";
import { MAX_FRAME_BYTES } from "@mimichunterz/mobileuse-protocol";
import type { RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";

interface Request {
  bytes: number;
  ready: PromiseWithResolvers<void>;
}

export class LogDelivery {
  private remaining = MAX_FRAME_BYTES;
  private readonly waiting = new Set<Request>();

  private drain() {
    for (const request of this.waiting) {
      if (request.bytes > this.remaining) return;
      this.waiting.delete(request);
      this.remaining -= request.bytes;
      request.ready.resolve();
    }
  }

  private async enqueue(bytes: number, signal: AbortSignal) {
    const request = { bytes, ready: Promise.withResolvers<void>() };
    this.waiting.add(request);
    using _cancel = addAbortListener(signal, () => {
      if (!this.waiting.delete(request)) return;
      request.ready.reject(signal.reason);
      this.drain();
    });
    await request.ready.promise;
  }

  async reserve(estimate: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const bytes = Math.min(estimate, MAX_FRAME_BYTES);
    if (this.waiting.size || bytes > this.remaining) await this.enqueue(bytes, signal);
    else this.remaining -= bytes;

    const release = () => {
      this.remaining += bytes;
      this.drain();
    };
    let writing = false;
    return {
      send(reply: RpcReplyOptions) {
        writing = true;
        reply.onFinish = release;
      },
      [Symbol.dispose]() {
        if (!writing) release();
      },
    };
  }

  reset(error: Error) {
    for (const request of this.waiting) request.ready.reject(error);
    this.waiting.clear();
  }
}
