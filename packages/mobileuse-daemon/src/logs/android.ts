import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice } from "../discovery/device.ts";
import {
  type AndroidLog,
  appIdFromUid,
  LogcatDecoder,
  parseIdentities,
  processHeader,
} from "./android-logcat.ts";
import { output, readChunks } from "./platform.ts";
import type { LogQuery } from "./query.ts";

const readClock = `now=$(date +%s%3N)
case "$now" in
  *[!0-9]*) dumpsys alarm | sed -n 's/.*nowRTC=\\([0-9]*\\).*/\\1/p' ;;
  *) echo "$now" ;;
esac`;
const listProcesses = `toybox ps -A -o PID,UID,NAME
dumpsys activity processes | sed -n '/^  \\*.* UID /p; /^    packageList=/p'`;
const launching = new Set<string>();
const listPackages = `cmd package list packages -U 2>/dev/null | grep '^package:.* uid:' ||
dumpsys package packages | grep -E '^  Package \\[|^    userId='`;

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
  const decoder = new LogcatDecoder();
  for await (const chunk of chunks) {
    const records: AndroidLog[] = [];
    for (const row of decoder.push(chunk)) {
      if (first) {
        first = false;
        await query.ready();
        if (app) await launch(device, app, shell, query);
      } else records.push(row);
    }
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
  decoder.finish();
}
