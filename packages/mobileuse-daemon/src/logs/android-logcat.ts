import { LogLevels, type LogRecord } from "@mimichunterz/mobileuse-protocol";

const buffers = new Map([
  [0, "main"],
  [3, "system"],
  [4, "crash"],
  [7, "kernel"],
]);
export const processHeader = /^ {2}\*\S+\* UID (\d+) ProcessRecord\{\S+ (\d+):([^/]+)\//m;
const userRange = 100_000;
export const appIdFromUid = (uid: number) => uid % userRange;

interface AndroidProcess {
  uid: number;
  name: string;
  packages?: string[];
  pending?: boolean;
}

export type AndroidLog = LogRecord & { pid: number; uid: number };

export function parseIdentities(text: string, apps: Map<number, string | null>) {
  const processes = new Map<number, AndroidProcess>();
  let managed: AndroidProcess | undefined;
  let pkg: string | undefined;
  for (const line of text.split("\n")) {
    const ps = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (ps?.[3]) {
      const uid = Number(ps[2]);
      const name = ps[3];
      // A fork can already have its app UID while ps still reports the
      // parent's name. Let ActivityManager identify it until ps catches up.
      if (
        name === "<pre-initialized>" ||
        (appIdFromUid(uid) >= 10_000 && /^zygote(64)?$/.test(name))
      )
        continue;
      processes.set(Number(ps[1]), { uid, name });
      continue;
    }
    const entry = processHeader.exec(line);
    if (entry?.[3]) {
      const uid = Number(entry[1]);
      const pid = Number(entry[2]);
      const current = processes.get(pid);
      managed = current?.uid === uid ? current : { uid, name: entry[3], pending: true };
      if (pid) processes.set(pid, managed);
      continue;
    }
    const packages = /^ {4}packageList=\{([^}]*)\}/.exec(line)?.[1];
    if (managed && packages !== undefined) {
      managed.packages = packages ? packages.split(/,\s*/) : [];
      managed = undefined;
      continue;
    }
    const installed = /^package:(\S+) uid:(\d+)/.exec(line);
    const header = /^ {2}Package \[([^\]]+)\]/.exec(line);
    if (header) pkg = header[1];
    const app = installed?.[1] ?? pkg;
    const uid = installed?.[2] ?? /^ {4}userId=(\d+)/.exec(line)?.[1];
    if (!app || !uid) continue;
    pkg = undefined;
    const id = appIdFromUid(Number(uid));
    const previous = apps.get(id);
    apps.set(id, previous === undefined || previous === app ? app : null);
  }
  function identify(row: AndroidLog) {
    const proc = processes.get(row.pid);
    let app = apps.get(appIdFromUid(row.uid));
    if (proc?.uid === row.uid) {
      row.process = proc.name;
      if (proc.packages) app = proc.packages.length === 1 ? proc.packages[0] : undefined;
    }
    if (app) row.app = app;
  }
  function runningPid(app: string) {
    for (const [pid, { name, uid, packages }] of processes) {
      if (packages?.length) {
        if (packages.includes(app)) return pid;
        continue;
      }
      const owner = apps.get(appIdFromUid(uid));
      if (owner ? owner === app : name === app || name.startsWith(`${app}:`)) return pid;
    }
    return undefined;
  }
  return { apps, processes, identify, runningPid };
}

function decodeLogcat(header: Buffer, data: Buffer): AndroidLog {
  const pid = header.readUInt32LE(4);
  const tid = header.readUInt32LE(8);
  const seconds = header.readUInt32LE(12);
  const ns = header.readUInt32LE(16);
  const buffer = header.readUInt32LE(20);
  const uid = header.readUInt32LE(24);
  if (data.length < 2 || ns >= 1_000_000_000) throw new Error("Invalid binary Logcat record");
  // logd can truncate the payload before the tag's NUL terminator.
  const end = data.indexOf(0, 1);
  const priority = data.readUInt8(0) - 2;
  const level = LogLevels[priority];
  return {
    source: "logcat",
    timestamp: `${new Date(seconds * 1000).toISOString().slice(0, 19)}.${String(ns).padStart(9, "0")}Z`,
    pid,
    tid,
    uid,
    buffer: buffers.get(buffer) ?? String(buffer),
    nativeLevel: "VDIWEF"[priority] ?? String(priority + 2),
    ...(level && { level }),
    tag: data.toString("utf8", 1, end < 0 ? data.length : end),
    message:
      end < 0
        ? ""
        : data.toString("utf8", end + 1, data.at(-1) === 0 ? data.length - 1 : data.length),
  };
}

export class LogcatDecoder {
  private tail = Buffer.alloc(0);

  // Yield the first record before reading further. Follow mode must acknowledge
  // readiness at exactly the same boundary as a streamed logcat connection.
  *push(chunk: Buffer): Generator<AndroidLog> {
    const bytes = this.tail.length ? Buffer.concat([this.tail, chunk]) : chunk;
    let offset = 0;
    while (offset + 4 <= bytes.length) {
      const length = bytes.readUInt16LE(offset);
      const header = bytes.readUInt16LE(offset + 2);
      if (header < 28) throw new Error(`Unsupported Logcat header length ${header}`);
      const end = offset + header + length;
      if (end > bytes.length) break;
      yield decodeLogcat(
        bytes.subarray(offset, offset + header),
        bytes.subarray(offset + header, end),
      );
      offset = end;
    }
    this.tail = Buffer.from(bytes.subarray(offset));
  }

  finish() {
    if (this.tail.length) throw new Error("Incomplete binary Logcat record");
  }
}
