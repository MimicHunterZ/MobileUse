import { randomBytes } from "node:crypto";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { formatRemainingDuration } from "./duration.ts";
import { DEFAULT_LOCK_TTL_MS } from "./duration-units.ts";
import type { DeviceLogs } from "./logs/device-logs.ts";

export interface DeviceLockRecord {
  lockId: string;
  deviceId: string;
  note: string;
  ttlMs: number;
  acquiredAt: number;
  expiresAt: number;
}

type ActiveLock = DeviceLockRecord & {
  unlock: AbortController;
  timer?: NodeJS.Timeout;
  logs?: DeviceLogs;
};

export interface DeviceLockView {
  lockId: string;
  deviceId: string;
  note: string;
  since: string;
  expiresIn: string;
}

export class LockManager {
  private readonly locksByDevice = new Map<string, ActiveLock>();
  private readonly locksById = new Map<string, ActiveLock>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly closing = new Set<Promise<void>>();
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  public acquire(
    deviceId: string,
    options: { ttlMs?: number; note?: string; logs?: DeviceLogs } = {},
  ): DeviceLockView {
    this.pruneExpired();
    const existing = this.locksByDevice.get(deviceId);
    const now = this.nowFn();
    if (existing) {
      throw new RpcProtocolError("DEVICE_BUSY", `Device ${deviceId} is already locked`, {
        deviceId,
        note: existing.note,
        since: new Date(existing.acquiredAt).toISOString(),
        expiresIn: formatRemainingDuration(existing.expiresAt - now),
      });
    }

    const ttlMs = options.ttlMs ?? DEFAULT_LOCK_TTL_MS;
    if (ttlMs <= 0) {
      throw new RpcProtocolError("INVALID_ARGS", "Lock TTL must be positive");
    }

    const lockId = `lock_${randomBytes(6).toString("hex")}`;
    const record: ActiveLock = {
      unlock: new AbortController(),
      ...(options.logs && { logs: options.logs }),
      lockId,
      deviceId,
      note: options.note ?? "",
      ttlMs,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    };
    this.locksByDevice.set(deviceId, record);
    this.locksById.set(lockId, record);
    this.schedule(record);
    return this.toView(record, now);
  }

  public release(options: { lockId?: string; deviceId?: string; force?: boolean }): {
    released: boolean;
    deviceId: string;
    lockId: string;
  } {
    this.pruneExpired();
    if (options.force) {
      if (!options.deviceId) {
        throw new RpcProtocolError("INVALID_ARGS", "unlock --force requires a target device");
      }
      const record = this.locksByDevice.get(options.deviceId);
      if (!record) {
        throw new RpcProtocolError("NOT_FOUND", `No active lock for device ${options.deviceId}`, {
          kind: "device",
          deviceId: options.deviceId,
        });
      }
      return this.unlock(record);
    }

    if (!options.lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "unlock requires --lock <lockId> (or MOBILEUSE_LOCK), or use --force with a device",
      );
    }
    const record = this.locksById.get(options.lockId);
    if (!record) {
      throw new RpcProtocolError("LOCK_REQUIRED", `Lock ${options.lockId} is invalid or expired`);
    }
    if (options.deviceId && options.deviceId !== record.deviceId) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `--device ${options.deviceId} conflicts with lock device ${record.deviceId}`,
      );
    }
    return this.unlock(record);
  }

  private unlock(record: ActiveLock) {
    this.deleteRecord(record);
    record.unlock.abort(new RpcProtocolError("LOCK_REQUIRED", "Device explicitly unlocked"));
    return { released: true, deviceId: record.deviceId, lockId: record.lockId };
  }

  private requireLock(
    lockId: string | undefined,
    explicitDeviceId: string | undefined,
  ): ActiveLock {
    this.pruneExpired();
    if (!lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "This command requires a device lock. Run `mobileuse lock` and pass --lock or set MOBILEUSE_LOCK.",
      );
    }
    const record = this.locksById.get(lockId);
    if (!record) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        `Lock ${lockId} is invalid or expired. Re-acquire with \`mobileuse lock\`.`,
      );
    }
    if (explicitDeviceId && explicitDeviceId !== record.deviceId) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `--device ${explicitDeviceId} conflicts with lock ${lockId} (bound to ${record.deviceId})`,
      );
    }
    return record;
  }

  public deviceDisconnected(deviceId: string): void {
    const record = this.locksByDevice.get(deviceId);
    if (!record) return;
    if (record.expiresAt <= this.nowFn()) this.deleteRecord(record);
    else record.logs?.deviceDisconnected();
  }

  public getLockForDevice(deviceId: string): DeviceLockView | null {
    this.pruneExpired();
    const record = this.locksByDevice.get(deviceId);
    return record ? this.toView(record, this.nowFn()) : null;
  }

  public list(): DeviceLockView[] {
    this.pruneExpired();
    const now = this.nowFn();
    return [...this.locksByDevice.values()].map((r) => this.toView(r, now));
  }

  public logs({
    lock,
    device,
    continuation,
  }: {
    lock?: string;
    device?: string;
    continuation?: boolean;
  }): DeviceLogs {
    const record = this.requireLock(lock, device);
    if (!record.logs)
      throw new RpcProtocolError("UNSUPPORTED", "Log collection unavailable on this device");
    if (!continuation) this.renew(record);
    return record.logs;
  }

  public enqueueLocked<T>(
    { lock, device }: { lock?: string; device?: string },
    signal: AbortSignal,
    task: (deviceId: string, unlocked: AbortSignal, logs: DeviceLogs | undefined) => Promise<T>,
  ): Promise<T> {
    const record = this.requireLock(lock, device);
    this.renew(record);
    const { deviceId } = record;
    const previous = this.queues.get(deviceId) ?? Promise.resolve();
    const run = previous.then(() => {
      signal.throwIfAborted();
      this.requireLock(lock, deviceId);
      return task(deviceId, record.unlock.signal, record.logs);
    });
    // `tail` only tracks queue position; the caller observes failures through `run`.
    const finish = () => {
      if (this.queues.get(deviceId) === tail) this.queues.delete(deviceId);
    };
    const tail = run.then(finish, finish);
    this.queues.set(deviceId, tail);
    return run;
  }

  private renew(record: ActiveLock) {
    record.expiresAt = this.nowFn() + record.ttlMs;
    this.schedule(record);
  }

  private schedule(record: ActiveLock) {
    clearTimeout(record.timer);
    const { expiresAt } = record;
    record.timer = setTimeout(
      () => {
        if (this.locksByDevice.get(record.deviceId) !== record || expiresAt !== record.expiresAt)
          return;
        if (expiresAt <= this.nowFn()) this.deleteRecord(record);
        else this.schedule(record);
      },
      Math.min(expiresAt - this.nowFn(), MAX_RPC_TIMEOUT_MS),
    ).unref();
  }

  public async close() {
    for (const record of this.locksByDevice.values()) this.unlock(record);
    await Promise.all(this.closing);
  }

  private pruneExpired(): void {
    const now = this.nowFn();
    for (const record of this.locksByDevice.values()) {
      if (record.expiresAt <= now) {
        this.deleteRecord(record);
      }
    }
  }

  private deleteRecord(record: ActiveLock): void {
    clearTimeout(record.timer);
    this.locksByDevice.delete(record.deviceId);
    this.locksById.delete(record.lockId);
    if (record.logs) {
      const closed = record.logs.close().finally(() => this.closing.delete(closed));
      this.closing.add(closed);
    }
  }

  private toView(record: DeviceLockRecord, now: number): DeviceLockView {
    return {
      lockId: record.lockId,
      deviceId: record.deviceId,
      note: record.note,
      since: new Date(record.acquiredAt).toISOString(),
      expiresIn: formatRemainingDuration(record.expiresAt - now),
    };
  }
}
