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
type Lease = { id: string; deviceId: string; socketName: string; pid: number };

function endpoint(id: string) {
  const dir = `/tmp/muse-adb-${id}`;
  const path = join(dir, "socket");
  return { dir, path, local: `localfilesystem:${path}` };
}

function abandoned(value: unknown): value is Omit<Lease, "id"> {
  if (!value || typeof value !== "object") return false;
  const { pid, deviceId, socketName } = value as Partial<Lease>;
  if (
    typeof pid !== "number" ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof deviceId !== "string" ||
    !/^\S+$/.test(deviceId) ||
    typeof socketName !== "string" ||
    !/^mobileuse_\d+$/.test(socketName)
  )
    return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

export class AdbForwards {
  private readonly records: string;
  private listing?: Promise<Map<string, string>>;
  private readonly pending = new Set<Promise<void>>();

  constructor(
    home: string,
    private readonly adb: RunAdb,
  ) {
    this.records = join(home, "forwards");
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
    const lease = { id, deviceId, socketName, pid: process.pid };
    const { dir, path, local } = endpoint(id);
    mkdirSync(this.records, { recursive: true, mode: 0o700 });
    // Record the unique endpoint before adb can create a listener, even if mused is killed mid-command.
    writeFileSync(join(this.records, id), JSON.stringify(lease), { flag: "wx", mode: 0o600 });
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
    let closing: Promise<void> | undefined;
    return { path, close: () => (closing ??= this.release(lease)) };
  }

  public async drain(): Promise<void> {
    await Promise.all(this.pending);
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

  private async remove({ id, deviceId, socketName }: Lease, rows: Map<string, string>) {
    const { dir, path, local } = endpoint(id);
    const record = join(this.records, id);
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || info.uid !== process.getuid?.())) return;
    const row = rows.get(local);
    if (row && row !== `${deviceId} ${local} localabstract:${socketName}`) {
      // The replacement listener owns this address now. Leave the socket file intact.
      unlinkSync(record);
      return;
    }
    if (row) await this.adb(["-s", deviceId, "forward", "--remove", local], 3000);
    if (info) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
      rmdirSync(dir);
    }
    unlinkSync(record);
  }
}
