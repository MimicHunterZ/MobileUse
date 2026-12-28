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
const listProcesses = `toybox ps -A -o PID,UID,NAME
dumpsys activity processes | sed -n '/^  \\*.* UID /p; /^    packageList=/p'`;
const processHeader = /^ {2}\*\S+\* UID (\d+) ProcessRecord\{\S+ (\d+):([^/]+)\//m;
const launching = new Set<string>();
const userRange = 100_000;
const appIdFromUid = (uid: number) => uid % userRange;
const listPackages = `cmd package list packages -U 2>/dev/null | grep '^package:.* uid:' ||
dumpsys package packages | grep -E '^  Package \\[|^    userId='`;

interface AndroidProcess {
  uid: number;
  name: string;
  packages?: string[];
  pending?: boolean;
}

type AndroidLog = LogRecord & { pid: number; uid: number };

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

async function launch(device: AndroidDevice, app: string, shell: string[], query: LogQuery) {
  const key = `${device.id}:${app}`;
  if (launching.has(key))
    throw new RpcProtocolError("DEVICE_BUSY", "Application is starting", { app });
  launching.add(key);
  await startActivity(app, shell, query).finally(() => launching.delete(key));
}

async function startActivity(app: string, shell: string[], query: LogQuery) {
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const intent = "-a android.intent.action.MAIN -c android.intent.category.LAUNCHER";
  const check = await output(
    "adb",
    [...shell, `cmd package resolve-activity --brief ${intent} -p ${quote(app)}`],
    query.signal,
  );
  const component = check.split("\n").find((line) => line.startsWith(`${app}/`));
  if (!component) throw new RpcProtocolError("NOT_FOUND", "No Android launcher activity", { app });
  // ActivityManager registers pending starts before the zygote assigns a PID.
  const command = `state=$(dumpsys activity processes ${quote(app)}) || exit 1
case "$state" in
  *'* UID '*' ProcessRecord{'*) printf '%s\\n' "$state" ;;
  'ACTIVITY MANAGER RUNNING PROCESSES'*) exec am start ${intent} -n ${quote(component)} 2>&1 ;;
  *) exit 1 ;;
esac`;
  query.checkActive();
  const result = await output("adb", [...shell, command], query.signal);
  if (result.startsWith("ACTIVITY MANAGER")) {
    const pid = Number(processHeader.exec(result)?.[2]);
    throw new RpcProtocolError("DEVICE_BUSY", "Application is already running or starting", {
      app,
      ...(pid && { pid }),
    });
  }
  if (/^Warning: Activity not started/m.test(result))
    throw new RpcProtocolError("DEVICE_BUSY", "Android reused a running activity", { app });
  if (/^Error|Exception occurred/m.test(result))
    throw new RpcProtocolError("INTERNAL", result.trim(), { app });
}

export function decodeLogcat(header: Buffer, data: Buffer): AndroidLog {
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

export async function androidLogs(device: AndroidDevice, query: LogQuery) {
  const { signal, params, launch: app } = query;
  const shell = ["-t", device.transportId, "shell", "-T"];
  const info = await output(
    "adb",
    [...shell, `${params.sinceMs ? readClock : ""}\n${listProcesses}\n${listPackages}`],
    signal,
  );
  let snapshot = parseIdentities(info, new Map());
  if (app) {
    const pid = snapshot.runningPid(app);
    if (pid)
      throw new RpcProtocolError("DEVICE_BUSY", "Application is already running", { app, pid });
  }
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
    const records: AndroidLog[] = [];
    while (offset + 4 <= bytes.length) {
      const length = bytes.readUInt16LE(offset);
      const header = bytes.readUInt16LE(offset + 2);
      if (header < 28) throw new Error(`Unsupported Logcat header length ${header}`);
      const end = offset + header + length;
      if (end > bytes.length) break;
      const row = decodeLogcat(
        bytes.subarray(offset, offset + header),
        bytes.subarray(offset + header, end),
      );
      if (first) {
        first = false;
        await query.ready();
        if (app) await launch(device, app, shell, query);
      } else records.push(row);
      offset = end;
    }
    tail = Buffer.from(bytes.subarray(offset));
    if (params.follow) {
      const unknown = records.filter(({ pid, uid }) => {
        const proc = snapshot.processes.get(pid);
        if (proc?.uid === uid && !proc.pending) return false;
        const id = appIdFromUid(uid);
        return id >= 10_000 || params.process || snapshot.apps.get(id) === null;
      });
      if (unknown.length) {
        const packages = unknown.some(({ uid }) => !snapshot.apps.has(appIdFromUid(uid)));
        const command = packages ? `${listProcesses}\n${listPackages}` : listProcesses;
        const current = await output("adb", [...shell, command], signal);
        snapshot = parseIdentities(current, packages ? new Map() : snapshot.apps);
      }
    }
    for (const row of records) snapshot.identify(row);
    await query.send(records, since);
  }
  if (tail.length) throw new Error("Incomplete binary Logcat record");
}
