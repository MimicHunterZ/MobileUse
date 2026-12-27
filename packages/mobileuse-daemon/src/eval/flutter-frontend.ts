import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CachedKernelArtifact } from "./flutter-kernel.ts";
import type { FlutterSdkInfo } from "./flutter-toolchain.ts";
import { pendingReply } from "./pending.ts";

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

function launchFrontend(sdk: FlutterSdkInfo, kernelBlobPath: string, packageConfigPath: string) {
  const workDir = mkdtempSync(join(tmpdir(), "mobileuse-flutter-fs-"));
  const outputDillPath = join(workDir, "expr_out.dill");
  const sdkRoot = sdk.patchedSdkRoot.endsWith("/") ? sdk.patchedSdkRoot : `${sdk.patchedSdkRoot}/`;

  const args = [
    sdk.frontendServerSnapshot,
    "--sdk-root",
    sdkRoot,
    "--incremental",
    "--no-print-incremental-dependencies",
    "--target=flutter",
    "--packages",
    packageConfigPath,
    "--initialize-from-dill",
    kernelBlobPath,
    "--assume-initialize-from-dill-up-to-date",
    "--output-dill",
    outputDillPath,
  ];
  const cleanup = () => rmSync(workDir, { recursive: true, force: true });
  let proc: ChildProcessWithoutNullStreams;
  try {
    proc = spawn(sdk.dartaotruntime, args, { cwd: workDir });
  } catch (error) {
    cleanup();
    throw error;
  }
  const stderr: string[] = [];
  let stdout = "";
  let waiting: PromiseWithResolvers<void> | undefined;
  let ended = false;
  let spawnError: Error | undefined;
  proc.stdin.on("error", () => {
    // The pipe can close before a failed spawn or exit is reported.
  });
  proc.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (ended) return;
    stdout += chunk;
    if (chunk.includes("\n")) waiting?.resolve();
  });
  proc.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString("utf8"));
    if (stderr.length > 32) stderr.shift();
  });
  function finish(error?: Error) {
    ended = true;
    if (error) spawnError = error;
    waiting?.resolve();
  }
  proc.on("error", finish);
  proc.once("exit", () => finish());

  function exitError(prefix: string) {
    const message = spawnError
      ? `Failed to start frontend_server: ${spawnError.message}`
      : `${prefix} (code=${proc.exitCode}): ${stderr.join("").slice(0, 300)}`;
    return new RpcProtocolError("INTERNAL", message);
  }

  async function nextLine(signal: AbortSignal) {
    let end = stdout.indexOf("\n");
    if (end < 0) {
      signal.throwIfAborted();
      if (ended) throw exitError("frontend_server exited");
      waiting = pendingReply<void>(signal, undefined);
      try {
        await waiting.promise;
      } finally {
        waiting = undefined;
      }
      end = stdout.indexOf("\n");
      if (end < 0) throw exitError("frontend_server exited unexpectedly");
    }
    const line = stdout.slice(0, end);
    stdout = stdout.slice(end + 1);
    return line.endsWith("\r") ? line.slice(0, -1) : line;
  }

  async function readResult(
    expectSources: boolean,
    signal: AbortSignal,
  ): Promise<{ outputFile: string | null; errorCount: number; diags: string[] }> {
    let key: string | null = null;
    let readingSources = false;
    const diags: string[] = [];
    while (true) {
      const line = await nextLine(signal);
      if (!key && line.startsWith("result ")) {
        key = line.slice("result ".length).trim();
        continue;
      }
      if (key && line.startsWith(key)) {
        if (expectSources && !readingSources) {
          readingSources = true;
          continue;
        }
        const rest = line.slice(key.length).trim();
        const lastSpace = rest.lastIndexOf(" ");
        if (lastSpace < 0) {
          return { outputFile: null, errorCount: Number.parseInt(rest, 10) || -1, diags };
        }
        const outputFile = rest.slice(0, lastSpace);
        const errorCount = Number.parseInt(rest.slice(lastSpace + 1), 10);
        return { outputFile, errorCount, diags };
      }
      if (!readingSources) diags.push(line);
    }
  }

  function stop() {
    if (!ended) {
      finish();
      try {
        proc.stdin.write("quit\n");
      } catch {
        // Ignore pipe write errors during shutdown.
      }
      setTimeout(() => {
        if (proc.exitCode !== null || proc.signalCode !== null) return;
        try {
          proc.kill("SIGKILL");
        } catch {
          // Ignore kill races.
        }
      }, 300).unref();
    }
    cleanup();
  }

  return {
    stdin: proc.stdin,
    stderr,
    readResult,
    stop,
    get alive() {
      return !ended;
    },
  };
}

export class FrontendServerProcess {
  private current: ReturnType<typeof launchFrontend> | undefined;
  private initializedRoot: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly launch: () => ReturnType<typeof launchFrontend>;

  constructor(sdk: FlutterSdkInfo, kernelBlobPath: string, packageConfigPath: string) {
    this.launch = () => launchFrontend(sdk, kernelBlobPath, packageConfigPath);
  }

  public isAlive(): boolean {
    return this.current?.alive === true;
  }

  public async ensureInitialized(rootLibraryUri: string, signal: AbortSignal): Promise<void> {
    if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
    await this.enqueue(async () => {
      if (this.isAlive() && this.initializedRoot === rootLibraryUri) return;
      signal.throwIfAborted();
      this.stop();
      this.current = this.launch();
      const { stdin, readResult } = this.current;
      try {
        stdin.write(`compile ${rootLibraryUri}\n`);
        const res = await readResult(true, signal);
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
      if (!this.current?.alive) {
        throw new RpcProtocolError("INTERNAL", "frontend_server process is not running");
      }
      const { stdin, stderr, readResult } = this.current;
      const key = randomUUID();
      const exprSingleLine = String(params.expression ?? "").replace(/\r?\n/g, " ");
      const payload = [
        `compile-expression ${key}`,
        exprSingleLine,
        ...[
          params.definitions,
          params.definitionTypes,
          params.typeDefinitions,
          params.typeBounds,
          params.typeDefaults,
        ].flatMap((items) => [...(items ?? []), key]),
        params.libraryUri ?? "",
        params.klass ?? "",
        params.method ?? "",
        String(Boolean(params.isStatic)),
        "",
      ].join("\n");
      let res: Awaited<ReturnType<typeof readResult>>;
      try {
        stderr.length = 0;
        stdin.write(payload);
        res = await readResult(false, signal);
      } catch (err) {
        // Abort, timeout, or process exit can leave unread stdout bytes; recycle the process.
        this.stop();
        throw err;
      }
      if (res.errorCount !== 0 || !res.outputFile) {
        const details =
          res.diags.join("\n").trim() ||
          stderr.join("").trim() ||
          `Expression compilation failed (errorCount=${res.errorCount})`;
        throw new RpcProtocolError("COMPILE_ERROR", details);
      }
      return readFileSync(res.outputFile).toString("base64");
    });
  }

  public stop(): void {
    const current = this.current;
    this.current = undefined;
    this.initializedRoot = undefined;
    current?.stop();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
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
