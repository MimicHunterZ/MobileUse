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
import type { ForwardHandle } from "./device.ts";

type RunAdb = (args: string[], timeout: number) => Promise<{ stdout: string }>;
type UnixLease = { id: string; kind: "unix"; deviceId: string; socketName: string; pid: number };
type TcpLease = {
  id: string;
  kind: "tcp";
  deviceId: string;
  localPort: number;
  remotePort: number;
  pid: number;
};
type Lease = UnixLease | TcpLease;

export type TcpForwardHandle = { host: string; port: number; close(): Promise<void> };

function endpoint(id: string) {
  const dir = `/tmp/muse-adb-${id}`;
  const path = join(dir, "socket");
  return { dir, path, local: `localfilesystem:${path}` };
}

function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isSafeInteger(port) && port >= 1 && port <= 65535;
}

function isProcessDead(pid: unknown): pid is number {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function abandoned(value: unknown): value is Omit<UnixLease, "id"> | Omit<TcpLease, "id"> {
  if (!value || typeof value !== "object") return false;
  if (!("deviceId" in value) || typeof value.deviceId !== "string" || !/^\S+$/.test(value.deviceId))
    return false;
  if (!("pid" in value) || !isProcessDead(value.pid) || !("kind" in value)) return false;
  if (value.kind === "tcp") {
    return (
      "localPort" in value &&
      isValidPort(value.localPort) &&
      "remotePort" in value &&
      isValidPort(value.remotePort)
    );
  }
  return (
    value.kind === "unix" &&
    "socketName" in value &&
    typeof value.socketName === "string" &&
    /^mobileuse_\d+$/.test(value.socketName)
  );
}

export class AdbForwards {
  private readonly records: string;
  private readonly adb: RunAdb;
  private listing: Promise<Map<string, string>> | undefined;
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
        if (abandoned(data)) void this.release({ ...data, id });
      } catch {
        // An unreadable record cannot authorize removal.
      }
    }
  }

  public async open(deviceId: string, socketName: string): Promise<ForwardHandle> {
    const id = randomUUID();
    const lease: UnixLease = { id, kind: "unix", deviceId, socketName, pid: process.pid };
    const { dir, path, local } = endpoint(id);
    // Record the unique endpoint before adb can create a listener, even if mused is killed mid-command.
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
    if (!isValidPort(remotePort)) {
      throw new Error(`Invalid remote TCP port: ${remotePort}`);
    }
    const { stdout } = await this.adb(
      ["-s", deviceId, "forward", "tcp:0", `tcp:${remotePort}`],
      5000,
    );
    const localPort = Number.parseInt(stdout.trim(), 10);
    if (!isValidPort(localPort)) {
      throw new Error(`Unexpected adb forward port: ${stdout.trim()}`);
    }
    const id = randomUUID();
    const lease: TcpLease = {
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
      await this.removeForward(deviceId, `tcp:${localPort}`).catch(() => {});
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

  private release(lease: Lease): Promise<void> {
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
    const task = this.listing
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

  private async remove(lease: Lease, rows: Map<string, string>) {
    const record = join(this.records, lease.id);
    if (lease.kind === "tcp") {
      const local = `tcp:${lease.localPort}`;
      const row = rows.get(local);
      if (row === `${lease.deviceId} ${local} tcp:${lease.remotePort}`) {
        await this.removeForward(lease.deviceId, local);
      }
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
