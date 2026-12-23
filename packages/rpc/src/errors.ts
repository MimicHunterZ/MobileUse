import type { ErrorCode, JsonValue } from "@mimichunterz/mobileuse-protocol";

export function asError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  return new Error(typeof cause === "string" ? cause : "Unexpected RPC failure", { cause });
}

export class FrameTooLargeError extends Error {
  public readonly frameLength: number;
  public readonly maxFrameBytes: number;

  constructor(frameLength: number, maxFrameBytes: number) {
    super(`Frame length ${frameLength} exceeds limit ${maxFrameBytes} bytes`);
    this.name = "FrameTooLargeError";
    this.frameLength = frameLength;
    this.maxFrameBytes = maxFrameBytes;
  }
}

export class FrameDecoderFailedError extends Error {
  override name = "FrameDecoderFailedError";

  constructor(cause: Error) {
    super("FrameDecoder is in a failed state after a framing error", { cause });
  }
}

export class InvalidUtf8FrameError extends Error {
  override name = "InvalidUtf8FrameError";

  constructor(cause: unknown) {
    super("Invalid UTF-8 frame", { cause });
  }
}

export class InvalidJsonFrameError extends SyntaxError {
  override name = "InvalidJsonFrameError";

  constructor(cause: SyntaxError) {
    super(`Invalid JSON frame: ${cause.message}`, { cause });
  }
}

export class InvalidRpcMessageError extends Error {
  override name = "InvalidRpcMessageError";

  constructor() {
    super("Received frame does not match RpcMessage schema");
  }
}

export class RpcProtocolError extends Error {
  public readonly code: ErrorCode;
  public readonly data: Record<string, JsonValue> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    data?: Record<string, JsonValue>,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RpcProtocolError";
    this.code = code;
    this.data = data;
  }
}

export class RpcRemoteError extends RpcProtocolError {
  override name = "RpcRemoteError";
}

export class RpcCancelledError extends Error {
  public readonly requestId: string;

  constructor(requestId: string, message = `Request ${requestId} was cancelled`) {
    super(message);
    this.name = "RpcCancelledError";
    this.requestId = requestId;
  }
}
