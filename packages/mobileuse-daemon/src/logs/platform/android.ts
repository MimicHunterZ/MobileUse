import { isUtf8 } from "node:buffer";
import type { LogLevel } from "@mimichunterz/mobileuse-protocol";
import type { AdbExecutor } from "../../discovery/adb-backend.ts";
import type { AndroidDevice } from "../../discovery/device.ts";
import { openLogStream } from "./stream.ts";
import type { LogAdapter, LogSink, LogStream } from "./types.ts";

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

const services = [
  "system_server",
  "surfaceflinger",
  "audioserver",
  "cameraserver",
  "mediaserver",
  "servicemanager",
  "lmkd",
  "tombstoned",
  "statsd",
  "incidentd",
];

interface Process {
  pid: number;
  uid: number;
  name: string;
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

export function openAndroidLogs(
  device: AndroidDevice,
  adbPath: string,
  runAdb: AdbExecutor,
  sink: LogSink,
): LogStream {
  const shell = ["-t", device.transportId, "shell", "-T"];
  const systems = new Map<number, Process>();
  return openLogStream(
    {
      platform: "android",
      command: adbPath,
      args: [...shell, "logcat", "-B", "-b", "main", "-b", "system", "-b", "crash", "-T", "1"],
      decode: decodeAndroid,
      async identify({ pid }, signal) {
        // Read starttime on both sides of the UID lookup to reject PID reuse during verification.
        const command = `cat /proc/${pid}/stat /proc/${pid}/status /proc/${pid}/stat || exit 1
        for p in $(pidof ${services.join(" ")}); do
          printf '\\000'
          cat /proc/$p/stat /proc/$p/status /proc/$p/stat 2>/dev/null
        done
        true`;
        const { stdout } = await runAdb([...shell, command], 4000, signal);
        signal.throwIfAborted();
        const [target, ...others] = stdout.split("\0").map(androidProcess);
        if (target?.pid !== pid) throw new Error(`Could not verify Android log process ${pid}`);
        systems.clear();
        for (const proc of others) {
          if (proc && proc.uid < 10000 && services.includes(proc.name)) systems.set(proc.pid, proc);
        }
        return (record) => record.uid === target.uid;
      },
      systemProcess(record) {
        const service = systems.get(record.pid);
        return service && service.uid === record.uid ? service.name : undefined;
      },
    },
    sink,
  );
}
