import type { ErrorCode, JsonValue } from "@mimichunterz/mobileuse-protocol";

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

export class RpcProtocolError extends Error {
  public readonly code: ErrorCode;
  public readonly data: Record<string, JsonValue> | undefined;

  constructor(code: ErrorCode, message: string, data?: Record<string, JsonValue>) {
    super(message);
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
