import type { Duplex } from "node:stream";
import {
  classifyRpcMessage,
  isRpcMessage,
  type JsonValue,
  MAX_FRAME_BYTES,
  type RpcCancel,
  type RpcErrorResponse,
  type RpcEvent,
  type RpcMessage,
  type RpcRequest,
  type RpcSuccessResponse,
  SdkMethod,
  stringifyJson,
} from "@mimichunterz/mobileuse-protocol";
import { RpcCancelledError, RpcProtocolError, RpcRemoteError } from "./errors.ts";
import { encodeFrame, FrameDecoder } from "./framing.ts";

export interface HeartbeatOptions {
  /** Interval between outgoing ping events. */
  intervalMs: number;
  /** Maximum time to wait for a pong before closing the connection. */
  timeoutMs: number;
}

export interface RpcConnectionOptions {
  maxFrameBytes?: number;
  defaultTimeoutMs?: number;
  heartbeat?: HeartbeatOptions;
  onProtocolError?: (error: Error) => void;
  onClose?: (reason?: Error) => void;
}

export interface RpcRequestOptions {
  requestId?: string;
  onSent?: () => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type RpcRequestHandler = (
  request: RpcRequest,
  signal: AbortSignal,
) => Promise<JsonValue> | JsonValue;

export type RpcEventListener = (event: RpcEvent) => void;

interface PendingOutbound {
  resolve: (value: JsonValue) => void;
  reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  cleanupSignal?: () => void;
}

export class RpcConnection {
  private readonly stream: Duplex;
  private readonly decoder: FrameDecoder;
  private readonly maxFrameBytes: number;
  private readonly defaultTimeoutMs: number;
  private readonly onProtocolError?: (error: Error) => void;
  private readonly onClose?: (reason?: Error) => void;

  private readonly pendingOutbound = new Map<string, PendingOutbound>();
  private readonly activeInbound = new Map<string, AbortController>();
  private readonly eventListeners = new Set<RpcEventListener>();
  private requestHandler?: RpcRequestHandler;

  private nextRequestSeq = 1;
  private readonly disconnect = new AbortController();
  public readonly closedSignal: AbortSignal = this.disconnect.signal;
  private heartbeatInterval?: ReturnType<typeof setInterval>;
  private heartbeatTimeout?: ReturnType<typeof setTimeout>;

  constructor(stream: Duplex, options: RpcConnectionOptions = {}) {
    this.stream = stream;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.decoder = new FrameDecoder(this.maxFrameBytes);
    this.onProtocolError = options.onProtocolError;
    this.onClose = options.onClose;

    this.stream.on("data", this.handleData);
    this.stream.on("end", this.handleStreamEnd);
    this.stream.on("close", this.handleStreamClose);
    this.stream.on("error", this.handleStreamError);

    if (options.heartbeat) {
      this.setHeartbeat(options.heartbeat);
    }
  }

  public get isClosed(): boolean {
    return this.closedSignal.aborted;
  }

  public onRequest(handler: RpcRequestHandler): void {
    this.requestHandler = handler;
  }

  public onEvent(listener: RpcEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public request<TResult extends JsonValue = JsonValue>(
    method: string,
    params?: Record<string, JsonValue>,
    options: RpcRequestOptions = {},
  ): Promise<TResult> {
    if (this.isClosed) {
      return Promise.reject(new RpcProtocolError("DISCONNECTED", "RPC connection is closed"));
    }

    const id = options.requestId ?? String(this.nextRequestSeq++);
    if (!id || this.pendingOutbound.has(id)) {
      return Promise.reject(
        new RpcProtocolError("INVALID_ARGS", "Empty or pending RPC request ID"),
      );
    }
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const message: RpcRequest = {
      id,
      method,
      ...(params !== undefined ? { params } : {}),
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
    };

    return new Promise<TResult>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new RpcCancelledError(id));
        return;
      }

      const entry: PendingOutbound = {
        resolve: (value) => resolve(value as TResult),
        reject,
      };

      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pendingOutbound.delete(id);
          entry.cleanupSignal?.();
          this.sendCancel(id);
          reject(
            new RpcProtocolError("TIMEOUT", `RPC request ${method} timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
      }

      if (options.signal) {
        const onAbort = () => {
          if (!this.pendingOutbound.delete(id)) {
            return;
          }
          if (entry.timer) clearTimeout(entry.timer);
          this.sendCancel(id);
          reject(new RpcCancelledError(id));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanupSignal = () => options.signal?.removeEventListener("abort", onAbort);
      }

      this.pendingOutbound.set(id, entry);

      try {
        this.sendRaw(message);
        options.onSent?.();
      } catch (err) {
        this.pendingOutbound.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        entry.cleanupSignal?.();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public sendEvent(method: string, params?: Record<string, JsonValue>): void {
    if (this.isClosed) {
      return;
    }
    const event: RpcEvent = {
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.sendRaw(event);
  }

  public sendCancel(id: string): void {
    if (this.isClosed) {
      return;
    }
    const cancel: RpcCancel = { id };
    this.sendRaw(cancel);
  }

  public close(reason?: Error): void {
    if (this.isClosed) {
      return;
    }
    const disconnectErr =
      reason instanceof RpcProtocolError
        ? reason
        : new RpcProtocolError("DISCONNECTED", reason?.message ?? "RPC connection closed");
    this.disconnect.abort(disconnectErr);

    this.setHeartbeat(undefined);

    this.stream.off("data", this.handleData);
    this.stream.off("end", this.handleStreamEnd);
    this.stream.off("close", this.handleStreamClose);
    this.stream.off("error", this.handleStreamError);

    for (const [id, pending] of this.pendingOutbound) {
      this.pendingOutbound.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.cleanupSignal?.();
      pending.reject(disconnectErr);
    }

    for (const [id, controller] of this.activeInbound) {
      this.activeInbound.delete(id);
      controller.abort();
    }

    if (!this.stream.destroyed) {
      this.stream.destroy();
    }

    this.onClose?.(reason);
  }

  private sendRaw(message: RpcMessage): void {
    const json = stringifyJson(message, false);
    const frame = encodeFrame(json, this.maxFrameBytes);
    this.stream.write(frame);
  }

  public setHeartbeat(opts: HeartbeatOptions | undefined): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = undefined;
    }

    if (!opts || this.isClosed) return;
    this.heartbeatInterval = setInterval(() => {
      if (this.isClosed) {
        return;
      }
      if (this.heartbeatTimeout) {
        // Previous ping still unacknowledged
        return;
      }
      this.sendEvent(SdkMethod.PING, { ts: Date.now() });
      this.heartbeatTimeout = setTimeout(() => {
        this.heartbeatTimeout = undefined;
        this.close(
          new RpcProtocolError(
            "DISCONNECTED",
            `Heartbeat pong not received within ${opts.timeoutMs}ms`,
          ),
        );
      }, opts.timeoutMs);
    }, opts.intervalMs);
  }

  private readonly handleData = (chunk: Buffer | Uint8Array): void => {
    let frames: Buffer[];
    try {
      frames = this.decoder.push(chunk);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.onProtocolError?.(error);
      this.close(error);
      return;
    }

    for (const payload of frames) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.toString("utf8"));
        if (!isRpcMessage(parsed))
          throw new Error("Received frame does not match RpcMessage schema");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const error = new Error(
          err instanceof SyntaxError ? `Invalid JSON frame: ${message}` : message,
        );
        this.onProtocolError?.(error);
        this.close(error);
        return;
      }

      this.dispatchMessage(parsed);
    }
  };

  private dispatchMessage(message: RpcMessage): void {
    const classified = classifyRpcMessage(message);

    switch (classified.kind) {
      case "request":
        void this.handleInboundRequest(classified.value);
        break;
      case "successResponse":
        this.handleSuccessResponse(classified.value);
        break;
      case "errorResponse":
        this.handleErrorResponse(classified.value);
        break;
      case "cancel":
        this.handleCancel(classified.value);
        break;
      case "event":
        this.handleEvent(classified.value);
        break;
    }
  }

  private async handleInboundRequest(req: RpcRequest): Promise<void> {
    if (!this.requestHandler) {
      this.sendErrorResponse(req.id, "UNSUPPORTED", `No handler for method ${req.method}`);
      return;
    }

    const controller = new AbortController();
    this.activeInbound.set(req.id, controller);

    try {
      const result = await this.requestHandler(req, controller.signal);
      if (this.isClosed || controller.signal.aborted) {
        return;
      }
      const response: RpcSuccessResponse = { id: req.id, result };
      this.sendRaw(response);
    } catch (err) {
      if (this.isClosed || controller.signal.aborted) {
        return;
      }
      if (err instanceof RpcProtocolError) {
        this.sendErrorResponse(req.id, err.code, err.message, err.data);
      } else {
        this.sendErrorResponse(
          req.id,
          "INTERNAL",
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      this.activeInbound.delete(req.id);
    }
  }

  private sendErrorResponse(
    id: string,
    code: RpcErrorResponse["error"]["code"],
    message: string,
    data?: Record<string, JsonValue>,
  ): void {
    if (this.isClosed) {
      return;
    }
    const response: RpcErrorResponse = {
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    };
    this.sendRaw(response);
  }

  private handleSuccessResponse(res: RpcSuccessResponse): void {
    const pending = this.pendingOutbound.get(res.id);
    if (!pending) {
      return;
    }
    this.pendingOutbound.delete(res.id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.cleanupSignal?.();
    pending.resolve(res.result);
  }

  private handleErrorResponse(res: RpcErrorResponse): void {
    const pending = this.pendingOutbound.get(res.id);
    if (!pending) {
      return;
    }
    this.pendingOutbound.delete(res.id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.cleanupSignal?.();
    pending.reject(new RpcRemoteError(res.error.code, res.error.message, res.error.data));
  }

  private handleCancel(cancel: RpcCancel): void {
    const controller = this.activeInbound.get(cancel.id);
    if (controller) {
      this.activeInbound.delete(cancel.id);
      controller.abort();
    }
  }

  private handleEvent(event: RpcEvent): void {
    if (event.method === SdkMethod.PING) {
      const ts = typeof event.params?.ts === "number" ? event.params.ts : Date.now();
      this.sendEvent(SdkMethod.PONG, { ts });
      return;
    }
    if (event.method === SdkMethod.PONG) {
      if (this.heartbeatTimeout) {
        clearTimeout(this.heartbeatTimeout);
        this.heartbeatTimeout = undefined;
      }
      return;
    }
    for (const listener of this.eventListeners) {
      listener(event);
    }
  }

  private readonly handleStreamEnd = (): void => {
    this.close();
  };

  private readonly handleStreamClose = (): void => {
    this.close();
  };

  private readonly handleStreamError = (err: Error): void => {
    this.close(err);
  };
}
