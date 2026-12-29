import { basename } from "node:path";
import type { LogLevel, LogRecord } from "@mimichunterz/mobileuse-protocol";

const levels = new Map<string, LogLevel>([
  ["Default", "info"],
  ["Release", "info"],
  ["Info", "info"],
  ["Debug", "debug"],
  ["Error", "error"],
  ["Fault", "fatal"],
]);

export const applicationDirectory = "/Containers/Bundle/Application/";
export const applicationPredicate = `processImagePath CONTAINS "${applicationDirectory}"`;
const runningBoard =
  "/System/Library/PrivateFrameworks/RunningBoardServices.framework/RunningBoardServices";

function decode(line: string) {
  if (!line || line.startsWith("Filtering the log data")) return;
  const {
    eventType,
    processID: pid,
    threadID: tid,
    userID: uid,
    timestamp,
    processImagePath: path,
    processImageUUID: uuid,
    bootUUID: boot,
    machTimestamp: at,
    formatString,
    senderImagePath: sender,
    messageType: nativeLevel,
    eventMessage: message,
    subsystem,
    category,
  }: Record<string, unknown> = JSON.parse(line);
  if (eventType !== "logEvent") return;
  if (typeof timestamp !== "string" || typeof message !== "string")
    throw new Error("Invalid iOS log event");
  const image = typeof path === "string" ? path : undefined;
  const level = typeof nativeLevel === "string" && levels.get(nativeLevel);
  const time = new Date(timestamp.replace(" ", "T")).toISOString();
  const fraction = /\.(\d+)/.exec(timestamp)?.[1];
  const record: LogRecord = {
    source: "oslog",
    timestamp: fraction ? `${time.slice(0, 19)}.${fraction}Z` : time,
    message,
    ...(image && { process: basename(image) }),
    ...(typeof sender === "string" && sender && { library: basename(sender) }),
    ...(typeof pid === "number" && { pid }),
    ...(typeof tid === "number" && { tid }),
    ...(typeof uid === "number" && { uid }),
    ...(level && { level }),
    ...(typeof nativeLevel === "string" && nativeLevel && { nativeLevel }),
    ...(typeof subsystem === "string" && { subsystem }),
    ...(typeof category === "string" && { category, tag: category }),
  };
  let identityChange: { app: string | null } | undefined;
  if (
    sender === runningBoard &&
    subsystem === "com.apple.runningboard" &&
    category === "connection"
  ) {
    if (formatString === "Initializing connection") identityChange = { app: null };
    if (formatString === "Identity resolved as %{public}@") {
      const matched =
        /^Identity resolved as (?:application<([\w.-]+)>|app<([\w.-]+)\(\(null\)\)>)$/.exec(
          message,
        );
      identityChange = { app: matched?.[1] ?? matched?.[2] ?? null };
    }
  }
  return { record, image, uuid, boot, at, identityChange };
}

export function events(lines: string[]) {
  const batch = [];
  for (const line of lines) {
    const event = decode(line);
    if (event) batch.push(event);
  }
  return batch;
}

type Event = ReturnType<typeof events>[number];

export function historyOwners() {
  const owners = new Map<number, { boot: string; uuid: string; at: number; app: string | null }>();
  return ({ record: { pid }, boot, uuid, at, identityChange }: Event) => {
    if (
      !pid ||
      typeof boot !== "string" ||
      !boot ||
      typeof uuid !== "string" ||
      !uuid ||
      typeof at !== "number"
    )
      return;
    const previous = owners.get(pid);
    if (previous?.boot === boot && previous.at > at) return;
    // Keep the reset time so a late handshake cannot restore a stale owner.
    // With no observed identity, an earlier --since lookup can still supply it.
    if (identityChange) owners.set(pid, { boot, uuid, at, app: identityChange.app });
    else if (previous?.boot !== boot || previous.uuid !== uuid) owners.delete(pid);
    return owners.get(pid)?.app ?? undefined;
  };
}

export function records(
  batch: Event[],
  paths: Map<string, string>,
  history: ReturnType<typeof historyOwners> | undefined,
) {
  return batch.map((event) => {
    const { record, image } = event;
    if (!image) return record;
    const app = history && image.includes(applicationDirectory) ? history(event) : paths.get(image);
    if (app) record.app = app;
    return record;
  });
}
