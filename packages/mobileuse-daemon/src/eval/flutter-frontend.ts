import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CachedKernelArtifact } from "./flutter-kernel.ts";
import type { FlutterSdkInfo } from "./flutter-toolchain.ts";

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

export class FrontendServerProcess {
  private proc: ChildProcess | null = null;
  private workDir: string | null = null;
  private buf = "";
  private readonly lines: string[] = [];
  private waiter: (() => void) | null = null;
  private readonly stderrChunks: string[] = [];
  private exited = false;
  private exitCode: number | null = null;
  private spawnError: Error | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private initializedRoot: string | null = null;
  private readonly sdk: FlutterSdkInfo;
  private readonly kernelBlobPath: string;
  private readonly packageConfigPath: string;

  constructor(sdk: FlutterSdkInfo, kernelBlobPath: string, packageConfigPath: string) {
    this.sdk = sdk;
    this.kernelBlobPath = kernelBlobPath;
    this.packageConfigPath = packageConfigPath;
  }

  public isAlive(): boolean {
    return this.proc !== null && !this.exited;
  }

  public async ensureInitialized(rootLibraryUri: string, signal: AbortSignal): Promise<void> {
    if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
    await this.enqueue(async () => {
      if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
      signal.throwIfAborted();
      this.stop();
      this.startProcess();
      try {
        const stdin = this.proc?.stdin;
        if (!stdin) throw new RpcProtocolError("INTERNAL", "frontend_server stdin unavailable");
        stdin.write(`compile ${rootLibraryUri}\n`);
        const res = await this.readResult(true, signal);
        if (res.errorCount !== 0) {
          throw new RpcProtocolError(
            "COMPILE_ERROR",
            res.diags.join("\n") || `frontend_server init failed (errorCount=${res.errorCount})`,
          );
        }
        stdin.write("accept\n");
        this.initializedRoot = rootLibraryUri;
      } catch (err) {
        this.stop();
        throw err;
      }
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
      let res: { outputFile: string | null; errorCount: number; diags: string[] };
      try {
        this.stderrChunks.length = 0;
        stdin.write(payload);
        res = await this.readResult(false, signal);
      } catch (err) {
        // Abort, timeout, or process exit can leave unread stdout bytes; recycle the process.
        this.stop();
        throw err;
      }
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
    const wasRunning = proc !== null && !this.exited;
    this.proc = null;
    this.initializedRoot = null;
    this.exited = true;
    this.wake();
    if (wasRunning) {
      try {
        proc.stdin?.write("quit\n");
      } catch {
        // Ignore pipe write errors during shutdown.
      }
      const killTimer = setTimeout(() => {
        try {
          if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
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

  private wake(): void {
    const w = this.waiter;
    if (w) {
      this.waiter = null;
      w();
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
    this.spawnError = null;
    this.workDir = mkdtempSync(join(tmpdir(), "mobileuse-flutter-fs-"));
    const outputDillPath = join(this.workDir, "expr_out.dill");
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
      outputDillPath,
    ];
    const proc = spawn(this.sdk.dartaotruntime, args, {
      cwd: this.workDir,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    proc.stdin.on("error", () => {
      // Ignore EPIPE when the process fails to start or exits before stdin drains.
    });
    proc.stdout.on("data", (chunk: Buffer) => {
      if (this.proc !== proc) return;
      const parts = (this.buf + chunk.toString("utf8")).split("\n");
      this.buf = parts.pop() ?? "";
      if (parts.length === 0) return;
      for (const part of parts) {
        this.lines.push(part.endsWith("\r") ? part.slice(0, -1) : part);
      }
      this.wake();
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      if (this.proc !== proc) return;
      this.stderrChunks.push(chunk.toString("utf8"));
      if (this.stderrChunks.length > 32) this.stderrChunks.shift();
    });
    proc.on("error", (err) => {
      if (this.proc !== proc) return;
      this.exited = true;
      this.spawnError = err;
      this.wake();
    });
    proc.on("exit", (code) => {
      if (this.proc !== proc) return;
      this.exited = true;
      this.exitCode = code;
      this.wake();
    });
  }

  private exitError(prefix: string): RpcProtocolError {
    if (this.spawnError) {
      return new RpcProtocolError(
        "INTERNAL",
        `Failed to start frontend_server: ${this.spawnError.message}`,
      );
    }
    return new RpcProtocolError(
      "INTERNAL",
      `${prefix} (code=${this.exitCode}): ${this.stderrChunks.join("").slice(0, 300)}`,
    );
  }

  private async nextLine(signal: AbortSignal): Promise<string> {
    const queued = this.lines.shift();
    if (queued !== undefined) return queued;
    signal.throwIfAborted();
    if (this.exited) {
      throw this.exitError("frontend_server exited");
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
    throw this.exitError("frontend_server exited unexpectedly");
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
        key = line.slice("result ".length).trim();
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

export interface FrontendLease {
  proc: FrontendServerProcess;
  release(): void;
}

interface PoolEntry {
  proc: FrontendServerProcess;
  packageConfigPath: string;
  users: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class FrontendServerPool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly idleTtlMs: number;

  constructor(idleTtlMs: number) {
    this.idleTtlMs = idleTtlMs;
  }

  public acquire(
    sdk: FlutterSdkInfo,
    {
      kernelBlobPath,
      packageConfigPath,
    }: Pick<CachedKernelArtifact, "kernelBlobPath" | "packageConfigPath">,
  ): FrontendLease {
    const key = JSON.stringify([packageConfigPath, sdk.sdkDir]);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        proc: new FrontendServerProcess(sdk, kernelBlobPath, packageConfigPath),
        packageConfigPath,
        users: 0,
      };
      this.entries.set(key, entry);
    }
    clearTimeout(entry.timer);
    entry.users++;
    let released = false;
    return {
      proc: entry.proc,
      release: () => {
        if (released || this.entries.get(key) !== entry) return;
        released = true;
        if (--entry.users !== 0) return;
        if (!entry.proc.isAlive()) {
          this.evict(key);
          return;
        }
        entry.timer = setTimeout(() => this.evict(key), this.idleTtlMs);
        entry.timer.unref();
      },
    };
  }

  public retireIdle(packageConfigPath: string): boolean {
    for (const [key, entry] of this.entries) {
      if (entry.packageConfigPath !== packageConfigPath) continue;
      if (entry.users > 0) return false;
      this.evict(key);
    }
    return true;
  }

  private evict(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(key);
    entry.proc.stop();
  }

  public dispose(): void {
    for (const key of this.entries.keys()) this.evict(key);
  }
}
