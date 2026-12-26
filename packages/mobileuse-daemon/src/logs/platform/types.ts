import type { LogEntry } from "@mimichunterz/mobileuse-protocol";

export type PlatformLog = Omit<
  LogEntry,
  "source" | "sequence" | "receivedAt" | "appId" | "sessionId"
>;

export type LogIdentity = Pick<PlatformLog, "pid" | "uid" | "path">;

export interface LogSink {
  onRecord(record: PlatformLog, owner: "app" | "system" | "unknown"): void;
  onLoss(reason: string, source?: "system" | number): void;
}

export interface LogTarget {
  appId: string;
  pid: number;
}

export interface LogStream {
  readonly canProbe: Promise<void>;
  readonly closed: Promise<void>;
  track(target: LogTarget, signal: AbortSignal): Promise<void>;
  close(): void;
}

export interface LogDecoder {
  push(chunk: Buffer): void;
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
