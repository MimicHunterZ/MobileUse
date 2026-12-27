import { LogLevels, type LogRecord } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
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

function assertStopped(app: string, { apps, processes }: ReturnType<typeof identities>) {
  for (const [pid, { name, uid }] of processes) {
    if (name === app || name.startsWith(`${app}:`) || apps.get(uid % 100000) === app) {
      throw new RpcProtocolError("DEVICE_BUSY", "Application is already running", { app, pid });
    }
  }
}

async function launch(app: string, shell: string[], query: LogQuery) {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const intent = "-a android.intent.action.MAIN -c android.intent.category.LAUNCHER";
  const check = await output(
    "adb",
    [
      ...shell,
      `cmd package resolve-activity --brief ${intent} -p ${quote(app)}\n${listProcesses}\n${listPackages}`,
    ],
    query.signal,
  );
  const component = check.split("\n").find((line) => line.startsWith(`${app}/`));
  if (!component) throw new RpcProtocolError("NOT_FOUND", "No Android launcher activity", { app });
  assertStopped(app, identities(check));
  query.checkActive();
  const result = await output(
    "adb",
    [...shell, `am start ${intent} -n ${quote(component)} 2>&1`],
    query.signal,
  );
  if (/^Warning: Activity not started/m.test(result))
    throw new RpcProtocolError("DEVICE_BUSY", "Android reused a running activity", { app });
  if (/^Error|Exception occurred/m.test(result))
    throw new RpcProtocolError("INTERNAL", result.trim(), { app });
}

function decode(header: Buffer, data: Buffer): LogRecord & { pid: number; uid: number } {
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
  return {
    source: "logcat",
    timestamp: `${new Date(seconds * 1000).toISOString().slice(0, 19)}.${String(ns).padStart(9, "0")}Z`,
    pid,
    tid,
    uid,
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
  let snapshot = identities(info);
  if (query.launch) assertStopped(query.launch, snapshot);
  const now = Number(info.split("\n", 1)[0]);
  if (params.sinceMs !== undefined && (!Number.isSafeInteger(now) || now <= 0))
    throw new Error("Missing Android clock");
  const since = params.sinceMs === undefined ? undefined : now - params.sinceMs;
  const command = params.follow ? "exec logcat -B -T 1" : "exec logcat -B -d";
  const chunks = readChunks(
    "adb",
    [...shell, command],
    signal,
    params.follow ? query.abort : undefined,
  );
  let first = params.follow;
  let tail = Buffer.alloc(0);
  for await (const chunk of chunks) {
    const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
    let offset = 0;
    const records: ReturnType<typeof decode>[] = [];
    while (offset + 4 <= bytes.length) {
      const length = bytes.readUInt16LE(offset);
      const header = bytes.readUInt16LE(offset + 2);
      if (header < 28) throw new Error(`Unsupported Logcat header length ${header}`);
      const end = offset + header + length;
      if (end > bytes.length) break;
      const row = decode(
        bytes.subarray(offset, offset + header),
        bytes.subarray(offset + header, end),
      );
      if (first) {
        first = false;
        await query.ready();
        if (query.launch) await launch(query.launch, shell, query);
      } else records.push(row);
      offset = end;
    }
    tail = Buffer.from(bytes.subarray(offset));
    if (params.follow) {
      const unknown = records.filter(
        ({ pid, uid }) =>
          snapshot.processes.get(pid)?.uid !== uid && (uid % 100000 >= 10000 || params.process),
      );
      if (unknown.length) {
        const packages = unknown.some(({ uid }) => !snapshot.apps.has(uid % 100000));
        const command = packages ? `${listProcesses}\n${listPackages}` : listProcesses;
        const current = identities(await output("adb", [...shell, command], signal));
        if (!packages) current.apps = snapshot.apps;
        snapshot = current;
      }
    }
    for (const row of records) {
      const proc = snapshot.processes.get(row.pid);
      if (proc?.uid === row.uid) row.process = proc.name;
      const app = snapshot.apps.get(row.uid % 100000);
      if (app) row.app = app;
    }
    await query.send(records, since);
  }
  if (tail.length) throw new Error("Incomplete binary Logcat record");
}
