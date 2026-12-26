import { isUtf8 } from "node:buffer";
import { LOGS_PROBE_TAG, type LogLevel } from "@mimichunterz/mobileuse-protocol";
import type { AdbExecutor } from "../../discovery/adb-backend.ts";
import type { AndroidDevice } from "../../discovery/device.ts";
import { openLogStream } from "./stream.ts";
import type { LogAdapter, LogIdentity, LogSink, LogStream, PlatformLog } from "./types.ts";

const levels = new Map<number, [string, LogLevel]>([
  [2, ["V", "verbose"]],
  [3, ["D", "debug"]],
  [4, ["I", "info"]],
  [5, ["W", "warn"]],
  [6, ["E", "error"]],
  [7, ["F", "fatal"]],
]);
const buffers = new Map([
  [0, "main"],
  [3, "system"],
  [4, "crash"],
  [7, "kernel"],
]);

export const decodeAndroid: LogAdapter["decode"] = (emit, loss) => {
  // Payload and header lengths are two unsigned 16-bit fields.
  const input = Buffer.allocUnsafe(2 * 0xffff);
  let available = 0;
  function read(header: Buffer, data: Buffer) {
    const pid = header.readUInt32LE(4);
    const uid = header.readUInt32LE(24);
    const priority = levels.get(data[0] ?? -1);
    const buffer = buffers.get(header.readUInt32LE(20));
    const ns = header.readUInt32LE(16);
    const delimiter = data.indexOf(0, 1);
    if (!priority || !buffer || ns >= 1_000_000_000 || delimiter < 0) {
      loss("Invalid Android logcat record", { pid, uid });
      return;
    }
    if (!isUtf8(data)) loss("Malformed UTF-8 in Android logcat record", { pid, uid });
    const [nativeLevel, level] = priority;
    emit({
      pid,
      tid: header.readUInt32LE(8),
      uid,
      deviceTime: `${header.readUInt32LE(12)}.${String(ns).padStart(9, "0")}`,
      buffer,
      nativeLevel,
      level,
      tag: data.toString("utf8", 1, delimiter),
      message: data.toString(
        "utf8",
        delimiter + 1,
        data.at(-1) === 0 ? data.length - 1 : data.length,
      ),
    });
  }

  return {
    push(chunk) {
      let copied = 0;
      while (copied < chunk.length) {
        const written = chunk.copy(input, available, copied);
        available += written;
        copied += written;
        let offset = 0;
        while (offset + 4 <= available) {
          const size = input.readUInt16LE(offset);
          const header = input.readUInt16LE(offset + 2);
          if (header < 28) throw new Error(`Unsupported logcat header length ${header}`);
          const end = offset + header + size;
          if (end > available) break;
          read(input.subarray(offset, offset + header), input.subarray(offset + header, end));
          offset = end;
        }
        if (offset && offset < available) input.copyWithin(0, offset, available);
        available -= offset;
      }
    },
    finish() {
      if (!available) return;
      const identity =
        available >= 28 ? { pid: input.readUInt32LE(4), uid: input.readUInt32LE(24) } : undefined;
      loss("Incomplete Android logcat frame", identity);
    },
  };
};

interface Process {
  pid: number;
  uid: number;
  name?: string;
}

function startTicks(stat: string, pid: number): string | undefined {
  if (!stat.startsWith(`${pid} (`)) return undefined;
  // Field 22 is starttime. Field 2 (comm) can contain spaces and closing parentheses.
  const end = stat.lastIndexOf(")");
  if (end < 0) return;
  const ticks = stat.slice(end + 2).split(" ")[19];
  return ticks && /^\d+$/.test(ticks) ? ticks : undefined;
}

export function androidProcess(snapshot: string): Process | undefined {
  const lines = snapshot.trim().split("\n");
  const pid = Number(/^Pid:\s+(\d+)/m.exec(snapshot)?.[1]);
  const uid = Number(/^Uid:\s+(\d+)/m.exec(snapshot)?.[1]);
  const name = /^Name:\s+([^\n]+)/m.exec(snapshot)?.[1];
  const ticks = startTicks(lines[0] ?? "", pid);
  if (
    !name ||
    !Number.isSafeInteger(uid) ||
    !ticks ||
    ticks !== startTicks(lines.at(-1) ?? "", pid)
  )
    return;
  return { pid, uid, name };
}

function appUid(uid: number | undefined) {
  if (uid === undefined) return;
  const id = uid % 100_000;
  return id >= 10_000 ? id : undefined;
}

export function androidSystemProcess(record: LogIdentity) {
  if (record.uid === undefined || appUid(record.uid) !== undefined) return;
  return record.process ?? `pid-${record.pid}`;
}

const listProcesses = "toybox ps -A -o PID,UID,NAME";
const listPackages = `cmd package list packages -U 2>/dev/null | grep '^package:.* uid:' ||
  dumpsys package packages | grep -E '^  Package \\[|^    userId='`;

export function androidProcesses(stdout: string) {
  const processes = new Map<number, Process>();
  const packages = new Map<number, string | null>();
  let name: string | undefined;
  for (const line of stdout.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (row?.[3]) {
      const pid = Number(row[1]);
      processes.set(pid, { pid, uid: Number(row[2]), name: row[3] });
      continue;
    }
    const installed = /^package:(\S+) uid:(\d+)/.exec(line);
    const header = /^ {2}Package \[([^\]]+)\]/.exec(line);
    if (header) name = header[1];
    const app = installed?.[1] ?? name;
    const uid = installed?.[2] ?? /^ {4}userId=(\d+)/.exec(line)?.[1];
    if (!app || !uid) continue;
    name = undefined;
    const id = appUid(Number(uid));
    if (id === undefined) continue;
    const previous = packages.get(id);
    packages.set(id, previous === undefined || previous === app ? app : null);
  }
  return { processes, packages };
}

export function describeAndroidProcess(
  record: PlatformLog,
  snapshot: ReturnType<typeof androidProcesses>,
  cacheMissing: boolean,
) {
  const { pid, uid } = record;
  const proc = snapshot.processes.get(pid);
  const name = proc?.uid === uid ? proc?.name : undefined;
  record.process = name ?? (pid ? `pid-${pid}` : "kernel");
  const id = appUid(uid);
  if (uid === undefined || id === undefined) return;
  const appId = snapshot.packages.get(id) ?? name?.split(":")[0];
  if (appId) record.appId = appId;
  // A short-lived process may already have exited when ps runs.
  if (cacheMissing && !name) snapshot.processes.set(pid, { pid, uid });
}

type AndroidEvent = PlatformLog | { reason: string; identity: LogIdentity | undefined };

function processQuery(batch: AndroidEvent[], snapshot: ReturnType<typeof androidProcesses>) {
  let refresh = false;
  for (const event of batch) {
    if ("reason" in event) continue;
    const { pid, uid } = event;
    const id = appUid(uid);
    if (id === undefined || snapshot.processes.get(pid)?.uid === uid) continue;
    if (!snapshot.packages.has(id)) return "packages";
    refresh = true;
  }
  return refresh ? "processes" : undefined;
}

export function androidDecoder(
  shell: string[],
  runAdb: AdbExecutor,
  sink: Pick<LogSink, "onSystemCoverage">,
  history: NonNullable<LogSink["history"]>,
): LogAdapter["decode"] {
  return (emit, loss) => {
    const batch: AndroidEvent[] = [];
    const decoder = decodeAndroid(
      (record) => batch.push(record),
      (reason, identity) => {
        // finish() can report a trailing partial frame outside of a batch.
        if (!batch.length) loss(reason, identity);
        else batch.push({ reason, identity });
      },
    );
    let snapshot = androidProcesses("");
    let retry = true;

    async function refresh(includePackages: boolean, signal: AbortSignal | undefined) {
      const command = includePackages ? `${listProcesses}\n${listPackages}` : listProcesses;
      try {
        const { stdout } = await runAdb([...shell, command], 4000, signal);
        const next = androidProcesses(stdout);
        if (!next.processes.size) throw new Error("Empty Android process list");
        if (!includePackages) next.packages = snapshot.packages;
        snapshot = next;
        retry = false;
        sink.onSystemCoverage(undefined);
      } catch {
        if (signal?.aborted) return;
        retry = true;
        sink.onSystemCoverage("Android process names unavailable");
      }
    }

    return {
      async push(chunk, signal) {
        decoder.push(chunk);
        let checked = false;
        let cacheMissing = false;
        for (const record of batch) {
          if ("reason" in record) {
            loss(record.reason, record.identity);
            continue;
          }
          const replaying = history.isReplaying();
          if (replaying && record.deviceTime === history.after) continue;
          // A history marker can switch the rest of this same batch to live capture.
          if (!checked && (retry || !replaying)) {
            checked = true;
            const query = retry ? "packages" : processQuery(batch, snapshot);
            if (query) {
              await refresh(query === "packages", signal);
              if (signal?.aborted) return;
              cacheMissing = !retry && !replaying;
            }
          }
          describeAndroidProcess(record, snapshot, cacheMissing);
          emit(record);
        }
        batch.length = 0;
      },
      finish: decoder.finish,
    };
  };
}

export function openAndroidLogs(
  device: AndroidDevice,
  adbPath: string,
  runAdb: AdbExecutor,
  sink: LogSink,
): LogStream {
  const shell = ["-t", device.transportId, "shell", "-T"];
  const { history } = sink;
  if (!history) throw new Error("Missing Android log history marker");
  const resume = history.after ? ` -T ${history.after}` : "";
  const writeMarker = `log -p i -t ${LOGS_PROBE_TAG} ${history.marker}`;
  const stream = openLogStream(
    {
      platform: "android",
      command: adbPath,
      args: [...shell, `${writeMarker}; exec logcat -B${resume}`],
      decode: androidDecoder(shell, runAdb, sink, history),
      async identify({ pid }, signal) {
        // Read starttime on both sides of the UID lookup to reject PID reuse.
        const command = `cd /proc/${pid} && cat stat status stat`;
        const { stdout } = await runAdb([...shell, command], 4000, signal);
        const target = androidProcess(stdout);
        if (target?.pid !== pid) throw new Error(`Could not verify Android log process ${pid}`);
        return (record) => record.uid === target.uid;
      },
      systemProcess: androidSystemProcess,
    },
    sink,
  );
  let retrying = false;
  return {
    ...stream,
    async retryHistory() {
      if (retrying) return;
      retrying = true;
      try {
        await runAdb([...shell, writeMarker], 4000, stream.signal);
      } finally {
        retrying = false;
      }
    },
  };
}
