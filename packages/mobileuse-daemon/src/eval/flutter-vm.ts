import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CompileExpressionParams } from "./flutter-frontend.ts";

// Read truncated Dart VM Service strings in 32 KiB char slices to stay below
// Dart's 64 KiB response/truncation limit while keeping getObject round-trips low.
const STRING_CHUNK_CHARS = 32_768;

export class VmRpcError extends Error {
  public readonly code: number;
  public readonly rpcMessage: string;
  public readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(`VM Service RPC error ${code}: ${message}`);
    this.code = code;
    this.rpcMessage = message;
    this.data = data;
  }
}

const WS_CLIENT_CLOSE_FRAME = Buffer.from([0x88, 0x80, 0x00, 0x00, 0x00, 0x00]);

export type VmWsProbeResult =
  | { readonly kind: "ready"; readonly wsUri: string }
  | { readonly kind: "redirect"; readonly wsUri: string }
  | { readonly kind: "unreachable" };

function tryParseUrl(raw: string, base?: URL): URL | null {
  try {
    return base ? new URL(raw, base) : new URL(raw);
  } catch {
    return null;
  }
}

export function parseVmServiceUrl(rawUri: string): { url: URL; port: number } {
  const parsed = tryParseUrl(rawUri);
  if (!parsed) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid Flutter VM Service URI: ${rawUri}`);
  }
  const port = Number.parseInt(parsed.port, 10);
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Missing port in VM Service URI: ${rawUri}`);
  }
  return { url: parsed, port };
}

export function formatVmServiceWsUri(url: URL, host: string, port: number): string {
  const rewritten = new URL(url.toString());
  rewritten.hostname = host;
  rewritten.port = String(port);
  return rewritten.toString();
}

function normalizeRedirectWsUri(
  location: string,
  baseWsUri: string,
  isSecure: boolean,
): string | null {
  const baseUrl = tryParseUrl(baseWsUri);
  if (!baseUrl) return null;
  baseUrl.protocol = isSecure ? "https:" : "http:";
  const target = tryParseUrl(location, baseUrl);
  if (!target) return null;
  if (target.protocol === "http:") {
    target.protocol = "ws:";
  } else if (target.protocol === "https:") {
    target.protocol = "wss:";
  } else if (target.protocol !== "ws:" && target.protocol !== "wss:") {
    return null;
  }
  if (!target.pathname.endsWith("/ws")) {
    target.pathname = target.pathname.endsWith("/")
      ? `${target.pathname}ws`
      : `${target.pathname}/ws`;
  }
  return target.toString();
}

export async function probeVmServiceWsUri(
  wsUri: string,
  signal: AbortSignal,
): Promise<VmWsProbeResult> {
  signal.throwIfAborted();
  const probeUrl = tryParseUrl(wsUri);
  if (!probeUrl) {
    return { kind: "unreachable" };
  }
  const isSecure = probeUrl.protocol === "wss:";
  if (!isSecure && probeUrl.protocol !== "ws:") {
    return { kind: "unreachable" };
  }

  // Send a valid RFC 6455 Upgrade handshake: raw Dart vm-service crashes its service isolate
  // with an uncaught WebSocketException if /ws receives a plain non-Upgrade HTTP GET.
  return await new Promise<VmWsProbeResult>((resolve, reject) => {
    const requestFn = isSecure ? httpsRequest : httpRequest;
    const req = requestFn({
      hostname: probeUrl.hostname,
      port: probeUrl.port || (isSecure ? 443 : 80),
      path: `${probeUrl.pathname}${probeUrl.search}`,
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      },
    });

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      req.destroy();
      finish(() => reject(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    req.on("upgrade", (_res, socket) => {
      try {
        socket.end(WS_CLIENT_CLOSE_FRAME);
      } catch {
        socket.destroy();
      }
      finish(() => resolve({ kind: "ready", wsUri }));
    });
    req.on("response", (res) => {
      const status = res.statusCode ?? 0;
      const location = typeof res.headers.location === "string" ? res.headers.location : null;
      res.resume();
      const isRedirect =
        status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
      if (isRedirect && location) {
        const redirected = normalizeRedirectWsUri(location, wsUri, isSecure);
        if (redirected) {
          finish(() => resolve({ kind: "redirect", wsUri: redirected }));
          return;
        }
      }
      finish(() => resolve({ kind: "unreachable" }));
    });
    req.on("error", () => {
      finish(() => {
        if (signal.aborted) {
          reject(signal.reason);
        } else {
          resolve({ kind: "unreachable" });
        }
      });
    });
    req.end();
  });
}

function isVmObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// The VM callback has required fields even though the frontend can compile standalone snippets.
type VmCompileParams = Required<Omit<CompileExpressionParams, "klass" | "method">> &
  Pick<CompileExpressionParams, "klass" | "method">;

function compileParams(value: unknown): VmCompileParams | undefined {
  if (!isVmObject(value)) return;
  const {
    isolateId,
    expression,
    libraryUri,
    definitions,
    definitionTypes,
    typeDefinitions,
    typeBounds,
    typeDefaults,
    klass,
    method,
    isStatic,
  } = value;
  if (
    typeof isolateId !== "string" ||
    !isolateId ||
    typeof expression !== "string" ||
    !expression ||
    typeof libraryUri !== "string" ||
    !isStringList(definitions) ||
    !isStringList(definitionTypes) ||
    !isStringList(typeDefinitions) ||
    !isStringList(typeBounds) ||
    !isStringList(typeDefaults) ||
    (klass != null && typeof klass !== "string") ||
    (method != null && typeof method !== "string") ||
    (isStatic != null && typeof isStatic !== "boolean")
  )
    return;
  return {
    expression,
    libraryUri,
    definitions,
    definitionTypes,
    typeDefinitions,
    typeBounds,
    typeDefaults,
    ...(klass != null && { klass }),
    ...(method != null && { method }),
    isStatic: isStatic ?? false,
  };
}

export class VmServiceClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly disconnected = new AbortController();
  private readonly incoming = new Set<Promise<void>>();
  public readonly closedSignal: AbortSignal = this.disconnected.signal;
  private compileHandler: ((params: VmCompileParams) => Promise<string>) | null = null;
  private readonly streamListeners = new Map<
    string,
    Set<(event: Record<string, unknown>) => void>
  >();
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void; cleanup: () => void }
  >();
  private readonly wsUrl: string;

  constructor(wsUrl: string) {
    this.wsUrl = wsUrl;
  }

  public async registerCompileExpression(
    handler: (params: VmCompileParams) => Promise<string>,
    signal: AbortSignal,
  ): Promise<void> {
    this.compileHandler = handler;
    try {
      await this.call(
        "registerService",
        { service: "compileExpression", alias: "mobileuse" },
        signal,
      );
    } catch (err) {
      this.compileHandler = null;
      throw err;
    }
  }

  public onStreamNotify(
    streamId: string,
    listener: (event: Record<string, unknown>) => void,
  ): () => void {
    let listeners = this.streamListeners.get(streamId);
    if (!listeners) {
      listeners = new Set();
      this.streamListeners.set(streamId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.streamListeners.delete(streamId);
      }
    };
  }

  public async connect(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        fn();
      };

      const onAbort = () => {
        finish(() => {
          try {
            ws.close();
          } catch {
            // Ignore close errors.
          }
          reject(signal.reason);
        });
      };
      signal.addEventListener("abort", onAbort, { once: true });

      ws.addEventListener("open", () => finish(resolve));
      ws.addEventListener("error", () =>
        finish(() =>
          reject(
            new RpcProtocolError("DISCONNECTED", `Failed to connect to VM Service ${this.wsUrl}`),
          ),
        ),
      );
      ws.addEventListener("close", () => {
        const closedErr = new RpcProtocolError("DISCONNECTED", "Dart VM Service connection closed");
        this.disconnected.abort(closedErr);
        finish(() => reject(closedErr));
        for (const entry of this.pending.values()) {
          entry.cleanup();
          entry.reject(closedErr);
        }
        this.pending.clear();
      });
      ws.addEventListener("message", (event) => this.handleMessage(event.data));
    });
  }

  public async call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    onSent?: () => void,
  ): Promise<T> {
    signal.throwIfAborted();
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw new RpcProtocolError("DISCONNECTED", "Dart VM Service is not connected");
    }
    return await new Promise<T>((resolve, reject) => {
      const id = String(this.nextId++);
      const onAbort = () => {
        this.pending.delete(id);
        reject(signal.reason);
      };
      const cleanup = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        cleanup,
      });
      try {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
        onSent?.();
      } catch (err) {
        this.pending.delete(id);
        cleanup();
        reject(err);
      }
    });
  }

  public async close(): Promise<void> {
    const ws = this.ws;
    this.ws = null;
    this.compileHandler = null;
    this.streamListeners.clear();
    this.disconnected.abort(
      new RpcProtocolError("DISCONNECTED", "Dart VM Service connection closed"),
    );
    await Promise.allSettled(this.incoming);
    if (!ws || ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 500);
      timer.unref();
      ws.addEventListener("close", done, { once: true });
      try {
        ws.close();
      } catch {
        done();
      }
    });
  }

  private handleMessage(text: unknown): void {
    if (typeof text !== "string") return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isVmObject(msg)) return;
    const { jsonrpc, id, method, params, error, result } = msg;
    if (jsonrpc !== "2.0") return;
    if (typeof method === "string") {
      if ("result" in msg || "error" in msg) return;
      if (id === undefined) {
        if (method !== "streamNotify" || !isVmObject(params)) return;
        const { streamId, event } = params;
        if (typeof streamId !== "string" || !isVmObject(event)) return;
        for (const listener of this.streamListeners.get(streamId) ?? []) listener(event);
        return;
      }
      if (typeof id !== "string" && !(typeof id === "number" && Number.isSafeInteger(id))) return;
      const task = this.handleIncoming(id, method, params);
      this.incoming.add(task);
      void task.then(
        () => this.incoming.delete(task),
        () => this.incoming.delete(task),
      );
      return;
    }
    // Only a valid response can consume a pending request. A malformed frame may precede it.
    if (typeof id !== "string" || method !== undefined) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    let failure: VmRpcError | undefined;
    if ("error" in msg) {
      if ("result" in msg || !isVmObject(error)) return;
      const { code, message, data } = error;
      if (typeof code !== "number" || !Number.isSafeInteger(code) || typeof message !== "string")
        return;
      failure = new VmRpcError(code, message, data);
    } else if (!isVmObject(result)) return;

    this.pending.delete(id);
    entry.cleanup();
    if (failure) entry.reject(failure);
    else entry.resolve(result);
  }

  private sendJson(payload: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }

  private async handleIncoming(
    id: string | number,
    method: string,
    params: unknown,
  ): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (method === "compileExpression" && this.compileHandler) {
      const request = compileParams(params);
      if (!request) {
        this.sendJson({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "Invalid compileExpression params" },
        });
        return;
      }
      try {
        const kernelBytes = await this.compileHandler(request);
        this.sendJson({
          jsonrpc: "2.0",
          id,
          result: { type: "Success", kernelBytes },
        });
      } catch (err) {
        const details = err instanceof Error ? err.message : String(err);
        this.sendJson({
          jsonrpc: "2.0",
          id,
          error: {
            code: 113,
            message: "Expression compilation error",
            data: { details },
          },
        });
      }
      return;
    }
    this.sendJson({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

export interface ServiceRegistrations {
  hasService(service: string): boolean;
}

export async function subscribeServiceRegistrations(
  client: VmServiceClient,
  signal: AbortSignal,
): Promise<ServiceRegistrations> {
  const registered = new Map<string, Set<string>>();
  const unsubscribe = client.onStreamNotify("Service", ({ kind, service, method, alias }) => {
    if (typeof service !== "string" || !service) return;
    const key = typeof method === "string" ? method : typeof alias === "string" ? alias : "";
    if (kind === "ServiceRegistered") {
      let providers = registered.get(service);
      if (!providers) {
        providers = new Set();
        registered.set(service, providers);
      }
      providers.add(key);
    } else if (kind === "ServiceUnregistered") {
      const providers = registered.get(service);
      if (!providers) return;
      providers.delete(key);
      if (providers.size === 0) {
        registered.delete(service);
      }
    }
  });

  try {
    await client.call("streamListen", { streamId: "Service" }, signal);
  } catch (err) {
    if (!(err instanceof VmRpcError && err.code === 103)) {
      unsubscribe();
      throw err;
    }
  }

  return {
    hasService: (service: string) => (registered.get(service)?.size ?? 0) > 0,
  };
}

export interface VmLibraryRef {
  id: string;
  uri: string;
}

export interface VmIsolate {
  id: string;
  rootLib?: VmLibraryRef;
  libraries?: VmLibraryRef[];
}

export interface VmInstanceRef {
  type?: string;
  kind?: string;
  id?: string;
  length?: number;
  message?: string;
  valueAsString?: string;
  valueAsStringIsTruncated?: boolean;
  class?: { id?: string; name?: string };
}

export async function readFullVmString(
  client: VmServiceClient,
  isolateId: string,
  instanceRef: VmInstanceRef,
  signal: AbortSignal,
): Promise<string> {
  if (!instanceRef.valueAsStringIsTruncated) {
    return instanceRef.valueAsString ?? "";
  }
  const objectId = instanceRef.id;
  const totalLen = instanceRef.length ?? 0;
  if (!objectId || totalLen <= 0) {
    return instanceRef.valueAsString ?? "";
  }
  let out = "";
  let offset = 0;
  while (offset < totalLen) {
    const count = Math.min(STRING_CHUNK_CHARS, totalLen - offset);
    const chunk = await client.call<{ valueAsString?: string }>(
      "getObject",
      { isolateId, objectId, offset, count },
      signal,
    );
    const piece = chunk.valueAsString ?? "";
    if (!piece.length) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Empty string chunk from Dart VM Service", {
        execution: "unknown",
      });
    }
    out += piece;
    offset += piece.length;
  }
  return out;
}
