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

export class VmServiceClient {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private compileHandler: ((params: CompileExpressionParams) => Promise<string>) | null = null;
  private readonly streamListeners = new Map<
    string,
    Set<(event: Record<string, unknown>) => void>
  >();
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void; cleanup: () => void }
  >();

  constructor(private readonly wsUrl: string) {}

  public async registerCompileExpression(
    handler: (params: CompileExpressionParams) => Promise<string>,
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

  public close(): Promise<void> {
    const ws = this.ws;
    this.ws = null;
    this.compileHandler = null;
    this.streamListeners.clear();
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise<void>((resolve) => {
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

  private handleMessage(data: unknown): void {
    const text =
      typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.method === "string" && msg.id !== undefined) {
      void this.handleIncoming(msg);
      return;
    }
    if (msg.method === "streamNotify" && msg.id === undefined) {
      const params = msg.params as
        | { streamId?: unknown; event?: Record<string, unknown> }
        | undefined;
      if (typeof params?.streamId === "string" && params.event) {
        const listeners = this.streamListeners.get(params.streamId);
        if (listeners) {
          for (const listener of listeners) {
            listener(params.event);
          }
        }
      }
      return;
    }
    if (msg.id !== undefined) {
      const id = String(msg.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      entry.cleanup();
      const err = msg.error as { code?: number; message?: string; data?: unknown } | undefined;
      if (err) {
        entry.reject(new VmRpcError(err.code ?? -1, err.message ?? "VM Service error", err.data));
      } else {
        entry.resolve(msg.result);
      }
    }
  }

  private sendJson(payload: Record<string, unknown>): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(payload));
  }

  private async handleIncoming(msg: Record<string, unknown>): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (msg.method === "compileExpression" && this.compileHandler) {
      try {
        const kernelBytes = await this.compileHandler(
          (msg.params ?? {}) as CompileExpressionParams,
        );
        this.sendJson({
          jsonrpc: "2.0",
          id: msg.id,
          result: { type: "Success", kernelBytes },
        });
      } catch (err) {
        const details = err instanceof Error ? err.message : String(err);
        this.sendJson({
          jsonrpc: "2.0",
          id: msg.id,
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
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${String(msg.method)}` },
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
  const unsubscribe = client.onStreamNotify("Service", (event) => {
    const kind = typeof event.kind === "string" ? event.kind : "";
    const service = typeof event.service === "string" ? event.service : "";
    if (!service) return;
    const key =
      typeof event.method === "string"
        ? event.method
        : typeof event.alias === "string"
          ? event.alias
          : "";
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

interface VmLibraryRef {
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

export interface ResolvedBridgeContext {
  readonly scope: Record<string, string>;
  readonly nullBindings: readonly string[];
  readonly defaultLibraryUri?: string;
}

export async function resolveBridgeContext(
  client: VmServiceClient,
  isolateId: string,
  isolate: VmIsolate,
  pinId: string | undefined,
  isNodeTarget: boolean,
  needDefaultLibrary: boolean,
  signal: AbortSignal,
): Promise<ResolvedBridgeContext> {
  const libs = isolate.libraries ?? [];
  const bridgeLibRef =
    libs.find((l) => l.uri === "package:mobileuse_flutter/src/eval_bridge.dart") ??
    libs.find((l) => l.uri.endsWith("/eval_bridge.dart"));
  if (!bridgeLibRef) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "mobileuse_flutter eval bridge library is not loaded in target isolate",
    );
  }
  const bridgeLib = await client.call<{ classes?: Array<{ id: string; name: string }> }>(
    "getObject",
    { isolateId, objectId: bridgeLibRef.id },
    signal,
  );
  const bridgeClassRef = bridgeLib.classes?.find((c) => c.name === "MobileUseEvalBridge");
  if (!bridgeClassRef) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      "MobileUseEvalBridge class not found in target isolate",
    );
  }
  const bridgeClass = await client.call<{ fields?: Array<{ id: string; name: string }> }>(
    "getObject",
    { isolateId, objectId: bridgeClassRef.id },
    signal,
  );

  const readStaticField = async (name: string): Promise<string> => {
    const fieldRef = bridgeClass.fields?.find((f) => f.name === name);
    if (!fieldRef) {
      throw new RpcProtocolError("UNSUPPORTED", `MobileUseEvalBridge.${name} field not found`);
    }
    const field = await client.call<{ staticValue?: VmInstanceRef }>(
      "getObject",
      { isolateId, objectId: fieldRef.id },
      signal,
    );
    const val = field.staticValue;
    if (!val?.id || val.type === "@Sentinel") {
      throw new RpcProtocolError(
        "INTERNAL",
        `MobileUseEvalBridge.${name} is not initialized (${val?.valueAsString ?? val?.type ?? "missing"})`,
      );
    }
    return val.id;
  };

  if (!pinId) {
    const runtimeId = await readStaticField("runtime");
    return { scope: { muBridge: runtimeId }, nullBindings: [] };
  }

  const [runtimeId, pinsMapId] = await Promise.all([
    readStaticField("runtime"),
    readStaticField("_pendingPins"),
  ]);
  const scope: Record<string, string> = { muBridge: runtimeId };
  const nullBindings: string[] = [];

  const pinsMap = await client.call<{
    associations?: Array<{ key?: VmInstanceRef; value?: VmInstanceRef }>;
  }>("getObject", { isolateId, objectId: pinsMapId }, signal);
  const assoc = (pinsMap.associations ?? []).find((a) => a.key?.valueAsString === pinId);
  if (!assoc?.value?.id) {
    throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} expired or missing`, {
      execution: "not_started",
    });
  }

  const pinEntry = await client.call<{
    fields?: Array<{ decl?: { name?: string }; value?: VmInstanceRef }>;
  }>("getObject", { isolateId, objectId: assoc.value.id }, signal);
  const fieldByName = new Map<string, VmInstanceRef>();
  for (const field of pinEntry.fields ?? []) {
    if (field.decl?.name && field.value) {
      fieldByName.set(field.decl.name, field.value);
    }
  }

  const bindingNames = isNodeTarget ? ["self", "state", "widget", "renderObject"] : ["self"];
  for (const name of bindingNames) {
    const ref = fieldByName.get(name);
    if (ref?.id && ref.kind !== "Null") {
      scope[name] = ref.id;
    } else if (isNodeTarget && name !== "self") {
      nullBindings.push(name);
    } else {
      throw new RpcProtocolError("STALE_REF", `Flutter eval pin ${pinId} is missing ${name}`, {
        execution: "not_started",
      });
    }
  }

  let defaultLibraryUri: string | undefined;
  if (needDefaultLibrary) {
    const primary =
      pickNonNull(fieldByName.get("state")) ??
      pickNonNull(fieldByName.get("widget")) ??
      pickNonNull(fieldByName.get("self"));
    if (primary?.class?.id) {
      const clsObj = await client.call<{ library?: { uri?: string } }>(
        "getObject",
        { isolateId, objectId: primary.class.id },
        signal,
      );
      defaultLibraryUri = clsObj.library?.uri;
    }
  }

  return { scope, nullBindings, defaultLibraryUri };
}

function pickNonNull(ref: VmInstanceRef | undefined): VmInstanceRef | undefined {
  return ref && ref.kind !== "Null" ? ref : undefined;
}

export function resolveTargetLibrary(
  isolate: VmIsolate,
  requestedLibrary: string | undefined,
  defaultLibraryUri: string | undefined,
): VmLibraryRef {
  const libs = isolate.libraries ?? [];
  if (requestedLibrary) {
    const exact = libs.find((lib) => lib.uri === requestedLibrary);
    if (exact) return exact;
    const normalized = requestedLibrary.startsWith("/")
      ? requestedLibrary.slice(1)
      : requestedLibrary;
    const matches = libs.filter(
      (lib) => lib.uri.endsWith(`/${normalized}`) || lib.uri.endsWith(`:${normalized}`),
    );
    if (matches.length === 0) {
      throw new RpcProtocolError(
        "NOT_FOUND",
        `Library not found in target Flutter isolate: ${requestedLibrary}`,
        { execution: "not_started" },
      );
    }
    if (matches.length > 1) {
      throw new RpcProtocolError(
        "AMBIGUOUS",
        `Multiple libraries match "${requestedLibrary}": ${matches.map((m) => m.uri).join(", ")}`,
        { execution: "not_started" },
      );
    }
    return matches[0] as VmLibraryRef;
  }

  if (defaultLibraryUri) {
    const declared = libs.find((lib) => lib.uri === defaultLibraryUri);
    if (declared) return declared;
  }
  if (!isolate.rootLib?.id || !isolate.rootLib?.uri) {
    throw new RpcProtocolError("INTERNAL", "Target Flutter isolate has no root library");
  }
  return isolate.rootLib;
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
