import { randomBytes } from "node:crypto";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { formatRemainingDuration } from "./duration.ts";

export interface DeviceLockRecord {
  lockId: string;
  deviceId: string;
  note: string;
  ttlMs: number;
  acquiredAt: number;
  expiresAt: number;
}

export interface DeviceLockView {
  lockId: string;
  deviceId: string;
  note: string;
  since: string;
  expiresIn: string;
}

export const DEFAULT_LOCK_TTL_MS = 10 * 60_000; // 10m

export class LockManager {
  private readonly locksByDevice = new Map<string, DeviceLockRecord>();
  private readonly locksById = new Map<string, DeviceLockRecord>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly onLoss = new Map<string, () => void>();
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  public acquire(
    deviceId: string,
    options: { ttlMs?: number; note?: string } = {},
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
    const record: DeviceLockRecord = {
      lockId,
      deviceId,
      note: options.note ?? "",
      ttlMs,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    };
    this.locksByDevice.set(deviceId, record);
    this.locksById.set(lockId, record);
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
      this.deleteRecord(record);
      return { released: true, deviceId: record.deviceId, lockId: record.lockId };
    }

    if (!options.lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "unlock requires --lock <lockId> (or MUSE_LOCK), or use --force with a device",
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
    this.deleteRecord(record);
    return { released: true, deviceId: record.deviceId, lockId: record.lockId };
  }

  /**
   * Validates the lock, ensures no conflict with explicit --device, renews TTL,
   * and returns the locked deviceId.
   */
  public requireAndRenew(lockId: string | undefined, explicitDeviceId?: string): string {
    const record = this.requireLock(lockId, explicitDeviceId);
    record.expiresAt = this.nowFn() + record.ttlMs;
    return record.deviceId;
  }

  private requireLock(
    lockId: string | undefined,
    explicitDeviceId: string | undefined,
  ): DeviceLockRecord {
    this.pruneExpired();
    if (!lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "This command requires a device lock. Run `muse lock` and pass --lock or set MUSE_LOCK.",
      );
    }
    const record = this.locksById.get(lockId);
    if (!record) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        `Lock ${lockId} is invalid or expired. Re-acquire with \`muse lock\`.`,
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

  public enqueueLocked<T>(
    { lock, device }: { lock?: string; device?: string },
    signal: AbortSignal,
    task: (deviceId: string, checkActive: () => void) => Promise<T>,
  ): Promise<T> {
    const deviceId = this.requireAndRenew(lock, device);
    const checkActive = () => {
      signal.throwIfAborted();
      this.requireLock(lock, deviceId);
    };
    return this.enqueue(deviceId, () => {
      checkActive();
      return task(deviceId, checkActive);
    });
  }

  /**
   * Serializes commands targeting the same device so multi-step operations do not interleave.
   */
  public enqueue<T>(deviceId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(deviceId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    // `tail` only tracks queue position; the caller observes failures through `run`.
    const tail = run
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(deviceId) === tail) {
          this.queues.delete(deviceId);
        }
      });
    this.queues.set(deviceId, tail);
    return run;
  }

  watchInput(lock: string | undefined, abort: (error: RpcProtocolError) => void) {
    const record = this.requireLock(lock, undefined);
    const lost = () =>
      abort(new RpcProtocolError("LOCK_REQUIRED", "Device lock lost during input"));
    let timer: NodeJS.Timeout;
    const schedule = () => {
      const left = record.expiresAt - this.nowFn();
      if (left <= 0) return this.pruneExpired();
      timer = setTimeout(schedule, Math.min(left, 0x7fffffff));
    };
    this.onLoss.set(record.lockId, lost);
    schedule();
    return () => {
      clearTimeout(timer);
      this.onLoss.delete(record.lockId);
    };
  }

  private pruneExpired(): void {
    const now = this.nowFn();
    for (const record of this.locksByDevice.values()) {
      if (record.expiresAt <= now) {
        this.deleteRecord(record);
      }
    }
  }

  private deleteRecord(record: DeviceLockRecord): void {
    this.locksByDevice.delete(record.deviceId);
    this.locksById.delete(record.lockId);
    this.onLoss.get(record.lockId)?.();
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
