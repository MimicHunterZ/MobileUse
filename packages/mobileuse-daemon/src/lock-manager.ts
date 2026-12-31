import { randomBytes } from "node:crypto";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { formatRemainingDuration } from "./duration.ts";
import { DEFAULT_LOCK_TTL_MS } from "./duration-units.ts";

export interface DeviceLockRecord {
  lockId: string;
  deviceId: string;
  note: string;
  ttlMs: number;
  acquiredAt: number;
  expiresAt: number;
}

type ActiveLock = DeviceLockRecord & { unlock: AbortController };

export interface DeviceLockView {
  lockId: string;
  deviceId: string;
  note: string;
  since: string;
  expiresIn: string;
}

export class LockManager {
  private readonly locksByDevice = new Map<string, ActiveLock>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  public acquire(
    deviceId: string,
    options: { ttlMs?: number; note?: string } = {},
  ): DeviceLockView {
    this.pruneAndFind();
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

    const record: ActiveLock = {
      unlock: new AbortController(),
      lockId: `lock_${randomBytes(6).toString("hex")}`,
      deviceId,
      note: options.note ?? "",
      ttlMs,
      acquiredAt: now,
      expiresAt: now + ttlMs,
    };
    this.locksByDevice.set(deviceId, record);
    return this.toView(record, now);
  }

  public release(options: { lockId?: string; deviceId?: string; force?: boolean }): {
    released: boolean;
    deviceId: string;
    lockId: string;
  } {
    const force = options.force;
    const lockId = force ? undefined : options.lockId;
    const match = this.pruneAndFind(lockId);
    if (force) {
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

    if (!lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "unlock requires --lock <lockId> (or MOBILEUSE_LOCK), or use --force with a device",
      );
    }
    if (!match) {
      throw new RpcProtocolError("LOCK_REQUIRED", `Lock ${lockId} is invalid or expired`);
    }
    if (options.deviceId && options.deviceId !== match.deviceId) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `--device ${options.deviceId} conflicts with lock device ${match.deviceId}`,
      );
    }
    return this.unlock(match);
  }

  private unlock(record: ActiveLock) {
    this.locksByDevice.delete(record.deviceId);
    record.unlock.abort(new RpcProtocolError("LOCK_REQUIRED", "Device explicitly unlocked"));
    return { released: true, deviceId: record.deviceId, lockId: record.lockId };
  }

  private requireLock(
    lockId: string | undefined,
    explicitDeviceId: string | undefined,
  ): ActiveLock {
    const record = this.pruneAndFind(lockId);
    if (!lockId) {
      throw new RpcProtocolError(
        "LOCK_REQUIRED",
        "This command requires a device lock. Run `mobileuse lock` and pass --lock or set MOBILEUSE_LOCK.",
      );
    }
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

  public getLockForDevice(deviceId: string): DeviceLockView | null {
    this.pruneAndFind();
    const record = this.locksByDevice.get(deviceId);
    return record ? this.toView(record, this.nowFn()) : null;
  }

  public list(): DeviceLockView[] {
    this.pruneAndFind();
    const now = this.nowFn();
    return [...this.locksByDevice.values()].map((r) => this.toView(r, now));
  }

  public authorize(
    lock: string | undefined,
    device: string | undefined,
  ): { deviceId: string; unlocked: AbortSignal } {
    const record = this.requireLock(lock, device);
    record.expiresAt = this.nowFn() + record.ttlMs;
    return { deviceId: record.deviceId, unlocked: record.unlock.signal };
  }

  public enqueueLocked<T>(
    { lock, device }: { lock?: string; device?: string },
    signal: AbortSignal,
    task: (deviceId: string, unlocked: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const { deviceId, unlocked } = this.authorize(lock, device);
    const previous = this.queues.get(deviceId) ?? Promise.resolve();
    const run = previous.then(() => {
      signal.throwIfAborted();
      this.requireLock(lock, deviceId);
      return task(deviceId, unlocked);
    });
    // `tail` only tracks queue position; the caller observes failures through `run`.
    const finish = () => {
      if (this.queues.get(deviceId) === tail) this.queues.delete(deviceId);
    };
    const tail = run.then(finish, finish);
    this.queues.set(deviceId, tail);
    return run;
  }

  private pruneAndFind(lockId?: string): ActiveLock | undefined {
    const now = this.nowFn();
    let match: ActiveLock | undefined;
    for (const record of this.locksByDevice.values()) {
      if (record.expiresAt <= now) this.locksByDevice.delete(record.deviceId);
      else if (record.lockId === lockId) match = record;
    }
    return match;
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
