import type { LogEntry } from "@mimichunterz/mobileuse-protocol";

export type PlatformLog = Omit<
  LogEntry,
  "source" | "sequence" | "receivedAt" | "appId" | "sessionId"
> & { appId?: string };

export type LogIdentity = Pick<PlatformLog, "pid" | "uid" | "path" | "process">;

export interface LogSink {
  readonly history?: { marker: string; after?: string; isReplaying(): boolean };
  onRecord(record: PlatformLog, owner: "app" | "system" | "unknown"): void;
  onLoss(reason: string, source?: "system" | "unbound" | number): void;
  onSystemCoverage(reason: string | undefined): void;
}

export interface LogTarget {
  appId: string;
  pid: number;
}

export interface ConsoleSink {
  readonly maxBytes: number;
  emit(record: PlatformLog): void;
  loss(reason: string, pid: number): void;
}

export interface ConsoleSession {
  readonly pid: number;
  readonly closed: Promise<void>;
  clear(): void;
  close(): void;
}

export interface LogStream {
  readonly canProbe: Promise<void>;
  readonly closed: Promise<void>;
  retryHistory?(): Promise<void>;
  launch?(appId: string, sink: ConsoleSink, signal: AbortSignal): Promise<ConsoleSession>;
  track(target: LogTarget, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface LogDecoder {
  push(chunk: Buffer, signal?: AbortSignal): void | Promise<void>;
  finish(): void;
}

export interface LogCommand {
  platform: "android" | "ios";
  command: string;
  args: string[];
}

export interface LogAdapter extends LogCommand {
  decode(
    emit: (record: PlatformLog) => void,
    loss: (reason: string, identity?: LogIdentity) => void,
  ): LogDecoder;
  identify(target: LogTarget, signal: AbortSignal): Promise<(record: LogIdentity) => boolean>;
  systemProcess(record: LogIdentity): string | undefined;
}
