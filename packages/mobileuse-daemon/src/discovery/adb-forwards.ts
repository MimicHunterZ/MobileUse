import { randomUUID } from "node:crypto";
import {
  type Dirent,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseSocketPid, type TcpForwardHandle, type UnixForwardHandle } from "./device.ts";

type RunAdb = (args: string[], timeout: number) => Promise<{ stdout: string }>;
type Lease = {
  id: string;
  deviceId: string;
  pid: number;
} & ({ kind: "unix"; socketName: string } | { kind: "tcp"; localPort: number; remotePort: number });

function endpoint(id: string) {
  const dir = `/tmp/mobileuse-adb-${id}`;
  const path = join(dir, "socket");
  return { dir, path, local: `localfilesystem:${path}` };
}

function readPort(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 65535
    ? value
    : undefined;
}

function isProcessDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

function readLease(id: string, value: unknown): Lease | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("deviceId" in value) ||
    !("pid" in value) ||
    !("kind" in value)
  )
    return;
  const { deviceId, pid, kind } = value;
  if (typeof deviceId !== "string" || !/^\S+$/.test(deviceId)) return;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return;
  if (kind === "tcp" && "localPort" in value && "remotePort" in value) {
    const localPort = readPort(value.localPort);
    const remotePort = readPort(value.remotePort);
    if (localPort === undefined || remotePort === undefined) return;
    return { id, kind, deviceId, pid, localPort, remotePort };
  }
  if (kind === "unix" && "socketName" in value) {
    const { socketName } = value;
    if (typeof socketName !== "string" || parseSocketPid(socketName) === undefined) return;
    return { id, kind, deviceId, pid, socketName };
  }
  return undefined;
}

export class AdbForwards {
  private readonly records: string;
  private readonly adb: RunAdb;
  private listing: Promise<ReadonlyMap<string, string>> | undefined;
  private readonly pending = new Set<Promise<void>>();

  constructor(home: string, adb: RunAdb) {
    this.records = join(home, "forwards");
    this.adb = adb;
  }

  public recover(): void {
    let entries: Dirent[];
    try {
      entries = readdirSync(this.records, { withFileTypes: true });
    } catch {
      return;
    }
    for (const { name: id } of entries.filter((e) => e.isFile())) {
      if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) continue;
      try {
        const data: unknown = JSON.parse(readFileSync(join(this.records, id), "utf8"));
        const lease = readLease(id, data);
        if (lease && isProcessDead(lease.pid)) void this.release(lease);
      } catch {
        // An unreadable record cannot authorize removal.
      }
    }
  }

  public async open(deviceId: string, socketName: string): Promise<UnixForwardHandle> {
    if (parseSocketPid(socketName) === undefined)
      throw new Error(`Invalid socket name: ${socketName}`);
    const id = randomUUID();
    const lease: Lease = { id, kind: "unix", deviceId, socketName, pid: process.pid };
    const { dir, path, local } = endpoint(id);
    // Record the unique endpoint before adb can create a listener, even if mobileuse-daemon is killed mid-command.
    this.writeLeaseRecord(lease);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      unlinkSync(join(this.records, id));
      throw error;
    }
    try {
      await this.adb(
        ["-s", deviceId, "forward", "--no-rebind", local, `localabstract:${socketName}`],
        5000,
      );
    } catch (error) {
      await this.release(lease);
      throw error;
    }
    return { path, close: this.onceRelease(lease) };
  }

  public async openTcp(deviceId: string, remotePort: number): Promise<TcpForwardHandle> {
    if (readPort(remotePort) === undefined) {
      throw new Error(`Invalid remote TCP port: ${remotePort}`);
    }
    const { stdout } = await this.adb(
      ["-s", deviceId, "forward", "tcp:0", `tcp:${remotePort}`],
      5000,
    );
    const text = stdout.trim();
    const localPort = /^\d{1,5}$/.test(text) ? readPort(Number(text)) : undefined;
    if (localPort === undefined) {
      throw new Error(`Unexpected adb forward port: ${text}`);
    }
    const id = randomUUID();
    const lease: Lease = {
      id,
      kind: "tcp",
      deviceId,
      localPort,
      remotePort,
      pid: process.pid,
    };
    try {
      this.writeLeaseRecord(lease);
    } catch (error) {
      // A failed exclusive write does not confer ownership of the record.
      await this.listForwards()
        .then((rows) => this.removeOwnedTcp(lease, rows))
        .catch(() => {
          // Keep the original registration error if rollback also fails.
        });
      throw error;
    }
    return { host: "127.0.0.1", port: localPort, close: this.onceRelease(lease) };
  }

  public async drain(): Promise<void> {
    await Promise.all(this.pending);
  }

  private writeLeaseRecord(lease: Lease): void {
    mkdirSync(this.records, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.records, lease.id), JSON.stringify(lease), {
      flag: "wx",
      mode: 0o600,
    });
  }

  private onceRelease(lease: Lease): () => Promise<void> {
    let closing: Promise<void> | undefined;
    return () => (closing ??= this.release(lease));
  }

  private removeForward(deviceId: string, local: string): Promise<{ stdout: string }> {
    return this.adb(["-s", deviceId, "forward", "--remove", local], 3000);
  }

  private listForwards(): Promise<ReadonlyMap<string, string>> {
    // Coalesce synchronous disconnects, but never reuse a list after its request starts.
    this.listing ??= Promise.resolve().then(async () => {
      this.listing = undefined;
      const { stdout } = await this.adb(["forward", "--list"], 4000);
      const rows = new Map<string, string>();
      for (const row of stdout.split(/\r?\n/)) {
        const local = row.split(" ", 2)[1];
        if (local) rows.set(local, row);
      }
      return rows;
    });
    return this.listing;
  }

  private release(lease: Lease): Promise<void> {
    const task = this.listForwards()
      .then((rows) => this.remove(lease, rows))
      .catch(() => {
        /* Keep the record for recovery when adb or the filesystem is unavailable. */
      })
      .finally(() => {
        this.pending.delete(task);
      });
    this.pending.add(task);
    return task;
  }

  private async removeOwnedTcp(
    lease: Extract<Lease, { kind: "tcp" }>,
    rows: ReadonlyMap<string, string>,
  ) {
    const local = `tcp:${lease.localPort}`;
    if (rows.get(local) === `${lease.deviceId} ${local} tcp:${lease.remotePort}`) {
      await this.removeForward(lease.deviceId, local);
    }
  }

  private async remove(lease: Lease, rows: ReadonlyMap<string, string>) {
    const record = join(this.records, lease.id);
    if (lease.kind === "tcp") {
      await this.removeOwnedTcp(lease, rows);
      unlinkSync(record);
      return;
    }
    const { id, deviceId, socketName } = lease;
    const { dir, path, local } = endpoint(id);
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || info.uid !== process.getuid?.())) return;
    const row = rows.get(local);
    if (row && row !== `${deviceId} ${local} localabstract:${socketName}`) {
      // The replacement listener owns this address now. Leave the socket file intact.
      unlinkSync(record);
      return;
    }
    if (row) await this.removeForward(deviceId, local);
    if (info) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
      rmdirSync(dir);
    }
    unlinkSync(record);
  }
}
