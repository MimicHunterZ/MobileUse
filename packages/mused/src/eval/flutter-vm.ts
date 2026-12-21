import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { FlutterSdkInfo } from "./flutter-toolchain.ts";

const FRONTEND_IDLE_TTL_MS = 120_000;
const STRING_CHUNK_CHARS = 32_768;

export interface CompileExpressionParams {
  expression?: string;
  definitions?: string[];
  definitionTypes?: string[];
  typeDefinitions?: string[];
  typeBounds?: string[];
  typeDefaults?: string[];
  libraryUri?: string;
  klass?: string;
  method?: string;
  isStatic?: boolean;
}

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

export class FrontendServerProcess {
  private proc: ChildProcess | null = null;
  private workDir: string | null = null;
  private outputDillPath = "";
  private buf = "";
  private readonly lines: string[] = [];
  private waiter: (() => void) | null = null;
  private readonly stderrChunks: string[] = [];
  private exited = false;
  private exitCode: number | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private initializedRoot: string | null = null;

  constructor(
    private readonly sdk: FlutterSdkInfo,
    private readonly kernelBlobPath: string,
    private readonly packageConfigPath: string,
  ) {}

  public isAlive(): boolean {
    return this.proc !== null && !this.exited;
  }

  public async ensureInitialized(rootLibraryUri: string, signal: AbortSignal): Promise<void> {
    if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
    await this.enqueue(async () => {
      if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
      this.stop();
      this.startProcess();
      const stdin = this.proc?.stdin;
      if (!stdin) throw new RpcProtocolError("INTERNAL", "frontend_server stdin unavailable");
      stdin.write(`compile ${rootLibraryUri}\n`);
      const res = await this.readResult(true, signal);
      if (res.errorCount !== 0) {
        this.stop();
        throw new RpcProtocolError(
          "COMPILE_ERROR",
          res.diags.join("\n") || `frontend_server init failed (errorCount=${res.errorCount})`,
        );
      }
      stdin.write("accept\n");
      this.initializedRoot = rootLibraryUri;
    });
  }

  public compileExpression(params: CompileExpressionParams, signal: AbortSignal): Promise<string> {
    return this.enqueue(async () => {
      signal.throwIfAborted();
      const stdin = this.proc?.stdin;
      if (!this.isAlive() || !stdin) {
        throw new RpcProtocolError("INTERNAL", "frontend_server process is not running");
      }
      const key = randomUUID();
      const exprSingleLine = String(params.expression ?? "").replace(/\r?\n/g, " ");
      const payload = [
        `compile-expression ${key}`,
        exprSingleLine,
        ...(params.definitions ?? []),
        key,
        ...(params.definitionTypes ?? []),
        key,
        ...(params.typeDefinitions ?? []),
        key,
        ...(params.typeBounds ?? []),
        key,
        ...(params.typeDefaults ?? []),
        key,
        params.libraryUri ?? "",
        params.klass ?? "",
        params.method ?? "",
        String(Boolean(params.isStatic)),
        "",
      ].join("\n");
      stdin.write(payload);
      const res = await this.readResult(false, signal);
      if (res.errorCount !== 0 || !res.outputFile) {
        const details =
          res.diags.join("\n").trim() ||
          this.stderrChunks.join("").trim() ||
          `Expression compilation failed (errorCount=${res.errorCount})`;
        throw new RpcProtocolError("COMPILE_ERROR", details);
      }
      return readFileSync(res.outputFile).toString("base64");
    });
  }

  public stop(): void {
    const proc = this.proc;
    this.proc = null;
    this.initializedRoot = null;
    if (proc && !this.exited) {
      try {
        proc.stdin?.write("quit\n");
      } catch {
        // Ignore pipe write errors during shutdown.
      }
      const killTimer = setTimeout(() => {
        try {
          if (!this.exited) proc.kill("SIGKILL");
        } catch {
          // Ignore kill races.
        }
      }, 300);
      killTimer.unref();
    }
    if (this.workDir) {
      rmSync(this.workDir, { recursive: true, force: true });
      this.workDir = null;
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private startProcess(): void {
    this.buf = "";
    this.lines.length = 0;
    this.stderrChunks.length = 0;
    this.exited = false;
    this.exitCode = null;
    this.workDir = mkdtempSync(join(tmpdir(), "muse-flutter-fs-"));
    this.outputDillPath = join(this.workDir, "expr_out.dill");
    const sdkRoot = this.sdk.patchedSdkRoot.endsWith("/")
      ? this.sdk.patchedSdkRoot
      : `${this.sdk.patchedSdkRoot}/`;

    const args = [
      this.sdk.frontendServerSnapshot,
      "--sdk-root",
      sdkRoot,
      "--incremental",
      "--no-print-incremental-dependencies",
      "--target=flutter",
      "--packages",
      this.packageConfigPath,
      "--initialize-from-dill",
      this.kernelBlobPath,
      "--assume-initialize-from-dill-up-to-date",
      "--output-dill",
      this.outputDillPath,
    ];
    const proc = spawn(this.sdk.dartaotruntime, args, {
      cwd: this.workDir,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    proc.stdout.on("data", (chunk: Buffer) => {
      this.buf += chunk.toString("utf8");
      let idx = this.buf.indexOf("\n");
      while (idx >= 0) {
        const line = this.buf.slice(0, idx).replace(/\r$/, "");
        this.buf = this.buf.slice(idx + 1);
        this.lines.push(line);
        const w = this.waiter;
        if (w) {
          this.waiter = null;
          w();
        }
        idx = this.buf.indexOf("\n");
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrChunks.push(chunk.toString("utf8"));
      if (this.stderrChunks.length > 32) this.stderrChunks.shift();
    });
    proc.on("exit", (code) => {
      this.exited = true;
      this.exitCode = code;
      const w = this.waiter;
      if (w) {
        this.waiter = null;
        w();
      }
    });
  }

  private async nextLine(signal: AbortSignal): Promise<string> {
    const queued = this.lines.shift();
    if (queued !== undefined) return queued;
    signal.throwIfAborted();
    if (this.exited) {
      throw new RpcProtocolError(
        "INTERNAL",
        `frontend_server exited (code=${this.exitCode}): ${this.stderrChunks.join("").slice(0, 300)}`,
      );
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        if (this.waiter === onWake) this.waiter = null;
        reject(signal.reason);
      };
      const onWake = () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      };
      this.waiter = onWake;
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const next = this.lines.shift();
    if (next !== undefined) return next;
    throw new RpcProtocolError(
      "INTERNAL",
      `frontend_server exited unexpectedly (code=${this.exitCode}): ${this.stderrChunks.join("").slice(0, 300)}`,
    );
  }

  private async readResult(
    expectSources: boolean,
    signal: AbortSignal,
  ): Promise<{ outputFile: string | null; errorCount: number; diags: string[] }> {
    let key: string | null = null;
    let state: 0 | 1 = 0;
    const diags: string[] = [];
    while (true) {
      const line = await this.nextLine(signal);
      if (!key && line.startsWith("result ")) {
        key = line.slice("result ".length);
        continue;
      }
      if (key && line.startsWith(key)) {
        if (expectSources && state === 0) {
          state = 1;
          continue;
        }
        const rest = line.slice(key.length).trim();
        if (!rest) return { outputFile: null, errorCount: -1, diags };
        const lastSpace = rest.lastIndexOf(" ");
        if (lastSpace < 0) {
          return { outputFile: null, errorCount: Number.parseInt(rest, 10) || -1, diags };
        }
        const outputFile = rest.slice(0, lastSpace);
        const errorCount = Number.parseInt(rest.slice(lastSpace + 1), 10);
        return { outputFile, errorCount, diags };
      }
      if (state === 0) diags.push(line);
    }
  }
}

export class FrontendServerPool {
  private readonly entries = new Map<
    string,
    { proc: FrontendServerProcess; timer?: ReturnType<typeof setTimeout> }
  >();

  constructor(private readonly idleTtlMs = FRONTEND_IDLE_TTL_MS) {}

  public acquire(
    key: string,
    sdk: FlutterSdkInfo,
    kernelBlobPath: string,
    packageConfigPath: string,
  ): FrontendServerProcess {
    let entry = this.entries.get(key);
    if (entry && !entry.proc.isAlive()) {
      this.evict(key);
      entry = undefined;
    }
    if (!entry) {
      entry = { proc: new FrontendServerProcess(sdk, kernelBlobPath, packageConfigPath) };
      this.entries.set(key, entry);
    }
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.evict(key), this.idleTtlMs);
    entry.timer.unref();
    return entry.proc;
  }

  public evict(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    this.entries.delete(key);
    entry.proc.stop();
  }

  public dispose(): void {
    for (const key of [...this.entries.keys()]) {
      this.evict(key);
    }
  }
}

const WS_CLIENT_CLOSE_FRAME = Buffer.from([0x88, 0x80, 0x00, 0x00, 0x00, 0x00]);

export type VmWsProbeResult =
  | { readonly kind: "ready"; readonly wsUri: string }
  | { readonly kind: "redirect"; readonly wsUri: string }
  | { readonly kind: "unreachable" };

function normalizeRedirectWsUri(
  location: string,
  baseWsUri: string,
  isSecure: boolean,
): string | null {
  let target: URL;
  try {
    const baseUrl = new URL(baseWsUri);
    baseUrl.protocol = isSecure ? "https:" : "http:";
    target = new URL(location, baseUrl);
  } catch {
    return null;
  }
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
  let probeUrl: URL;
  try {
    probeUrl = new URL(wsUri);
  } catch {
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
  private readonly streamListeners = new Map<
    string,
    Set<(event: Record<string, unknown>) => void>
  >();
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void; cleanup: () => void }
  >();

  constructor(
    private readonly wsUrl: string,
    private readonly compileHandler?: (params: CompileExpressionParams) => Promise<string>,
  ) {}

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
      ws.addEventListener("message", (event) => {
        const text =
          typeof event.data === "string"
            ? event.data
            : Buffer.from(event.data as ArrayBuffer).toString("utf8");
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
            entry.reject(
              new VmRpcError(err.code ?? -1, err.message ?? "VM Service error", err.data),
            );
          } else {
            entry.resolve(msg.result);
          }
        }
      });
    });
  }

  public call<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    onSent?: () => void,
  ): Promise<T> {
    signal.throwIfAborted();
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new RpcProtocolError("DISCONNECTED", "Dart VM Service is not connected"),
      );
    }
    return new Promise<T>((resolve, reject) => {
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

  private async handleIncoming(msg: Record<string, unknown>): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (msg.method === "compileExpression" && this.compileHandler) {
      try {
        const kernelBytes = await this.compileHandler(
          (msg.params ?? {}) as CompileExpressionParams,
        );
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { type: "Success", kernelBytes },
          }),
        );
      } catch (err) {
        const details = err instanceof Error ? err.message : String(err);
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: 113,
              message: "Expression compilation error",
              data: { details },
            },
          }),
        );
      }
      return;
    }
    ws.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${String(msg.method)}` },
      }),
    );
  }
}

export interface ServiceRegistrations {
  hasService(service: string): boolean;
  dispose(): void;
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
    dispose: unsubscribe,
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

interface VmInstanceRef {
  type?: string;
  kind?: string;
  id?: string;
  valueAsString?: string;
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
  const runtimeFieldRef = bridgeClass.fields?.find((f) => f.name === "runtime");
  if (!runtimeFieldRef) {
    throw new RpcProtocolError("UNSUPPORTED", "MobileUseEvalBridge.runtime field not found");
  }
  const runtimeField = await client.call<{ staticValue?: VmInstanceRef }>(
    "getObject",
    { isolateId, objectId: runtimeFieldRef.id },
    signal,
  );
  const staticVal = runtimeField.staticValue;
  if (!staticVal?.id || staticVal.type === "@Sentinel") {
    throw new RpcProtocolError(
      "INTERNAL",
      `MobileUseEvalBridge.runtime is not initialized (${staticVal?.valueAsString ?? staticVal?.type ?? "missing"})`,
    );
  }

  const scope: Record<string, string> = { muBridge: staticVal.id };
  const nullBindings: string[] = [];
  if (!pinId) {
    return { scope, nullBindings };
  }

  const pinsFieldRef = bridgeClass.fields?.find((f) => f.name === "_pendingPins");
  if (!pinsFieldRef) {
    throw new RpcProtocolError("UNSUPPORTED", "MobileUseEvalBridge._pendingPins field not found");
  }
  const pinsField = await client.call<{ staticValue?: VmInstanceRef }>(
    "getObject",
    { isolateId, objectId: pinsFieldRef.id },
    signal,
  );
  const pinsMapId = pinsField.staticValue?.id;
  if (!pinsMapId || pinsField.staticValue?.type === "@Sentinel") {
    throw new RpcProtocolError("INTERNAL", "MobileUseEvalBridge._pendingPins is not initialized");
  }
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

  const primary =
    pickNonNull(fieldByName.get("state")) ??
    pickNonNull(fieldByName.get("widget")) ??
    pickNonNull(fieldByName.get("self"));
  let defaultLibraryUri: string | undefined;
  if (primary?.class?.id) {
    const clsObj = await client.call<{ library?: { uri?: string } }>(
      "getObject",
      { isolateId, objectId: primary.class.id },
      signal,
    );
    defaultLibraryUri = clsObj.library?.uri;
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
      (lib) =>
        lib.uri === requestedLibrary ||
        lib.uri.endsWith(`/${normalized}`) ||
        lib.uri.endsWith(`:${normalized}`),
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
  instanceRef: {
    id?: string;
    length?: number;
    valueAsString?: string;
    valueAsStringIsTruncated?: boolean;
  },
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
