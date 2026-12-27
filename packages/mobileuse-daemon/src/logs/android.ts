import { LogLevels, type LogRecord } from "@mimichunterz/mobileuse-protocol";
import type { AndroidDevice } from "../discovery/device.ts";
import { output, readChunks } from "./platform.ts";
import type { LogQuery } from "./query.ts";

const buffers = new Map([
  [0, "main"],
  [3, "system"],
  [4, "crash"],
  [7, "kernel"],
]);
const readClock = `now=$(date +%s%3N)
case "$now" in
  *[!0-9]*) dumpsys alarm | sed -n 's/.*nowRTC=\\([0-9]*\\).*/\\1/p' ;;
  *) echo "$now" ;;
esac`;
const listProcesses = "toybox ps -A -o PID,UID,NAME";
const listPackages = `cmd package list packages -U 2>/dev/null | grep '^package:.* uid:' ||
dumpsys package packages | grep -E '^  Package \\[|^    userId='`;

function identities(text: string) {
  const processes = new Map<number, { uid: number; name: string }>();
  const apps = new Map<number, string | null>();
  let pkg: string | undefined;
  for (const line of text.split("\n")) {
    const ps = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (ps?.[3]) {
      processes.set(Number(ps[1]), { uid: Number(ps[2]), name: ps[3] });
      continue;
    }
    const installed = /^package:(\S+) uid:(\d+)/.exec(line);
    const header = /^ {2}Package \[([^\]]+)\]/.exec(line);
    if (header) pkg = header[1];
    const app = installed?.[1] ?? pkg;
    const uid = installed?.[2] ?? /^ {4}userId=(\d+)/.exec(line)?.[1];
    if (!app || !uid) continue;
    pkg = undefined;
    const id = Number(uid) % 100000;
    const previous = apps.get(id);
    apps.set(id, previous === undefined || previous === app ? app : null);
  }
  return { apps, processes };
}

function decode(header: Buffer, data: Buffer, snapshot: ReturnType<typeof identities>): LogRecord {
  const pid = header.readUInt32LE(4);
  const tid = header.readUInt32LE(8);
  const seconds = header.readUInt32LE(12);
  const ns = header.readUInt32LE(16);
  const buffer = header.readUInt32LE(20);
  const uid = header.readUInt32LE(24);
  const end = data.indexOf(0, 1);
  if (end < 0 || ns >= 1_000_000_000) throw new Error("Invalid binary Logcat record");
  const priority = data.readUInt8(0) - 2;
  const level = LogLevels[priority];
  const current = snapshot.processes.get(pid);
  const process = current?.uid === uid ? current.name : undefined;
  const app = snapshot.apps.get(uid % 100000);
  return {
    source: "logcat",
    timestamp: `${new Date(seconds * 1000).toISOString().slice(0, 19)}.${String(ns).padStart(9, "0")}Z`,
    pid,
    tid,
    uid,
    ...(process && { process }),
    ...(app && { app }),
    buffer: buffers.get(buffer) ?? String(buffer),
    nativeLevel: "VDIWEF"[priority] ?? String(priority + 2),
    ...(level && { level }),
    tag: data.toString("utf8", 1, end),
    message: data.toString("utf8", end + 1, data.at(-1) === 0 ? data.length - 1 : data.length),
  };
}

export async function androidLogs(device: AndroidDevice, query: LogQuery) {
  const { signal, params } = query;
  const shell = ["-t", device.transportId, "shell", "-T"];
  const info = await output(
    "adb",
    [...shell, `${params.sinceMs ? readClock : ""}\n${listProcesses}\n${listPackages}`],
    signal,
  );
  const snapshot = identities(info);
  const now = Number(info.split("\n", 1)[0]);
  if (params.sinceMs !== undefined && (!Number.isSafeInteger(now) || now <= 0))
    throw new Error("Missing Android clock");
  const since = params.sinceMs === undefined ? undefined : now - params.sinceMs;
  const chunks = readChunks("adb", [...shell, "exec logcat -B -d"], signal);
  let tail = Buffer.alloc(0);
  for await (const chunk of chunks) {
    const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    let offset = 0;
    const records: LogRecord[] = [];
    while (offset + 4 <= bytes.length) {
      const length = bytes.readUInt16LE(offset);
      const header = bytes.readUInt16LE(offset + 2);
      if (header < 28) throw new Error(`Unsupported Logcat header length ${header}`);
      const end = offset + header + length;
      if (end > bytes.length) break;
      records.push(
        decode(
          bytes.subarray(offset, offset + header),
          bytes.subarray(offset + header, end),
          snapshot,
        ),
      );
      offset = end;
    }
    tail = Buffer.from(bytes.subarray(offset));
    await query.send(records, since);
  }
  if (tail.length) throw new Error("Incomplete binary Logcat record");
}
