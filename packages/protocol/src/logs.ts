import {
  DEFAULT_LOG_SCOPE,
  type LogSource,
  type LogState,
  type LogsParams,
  type LogsResult,
  LogsResultSchema,
} from "../../../protocol/schema/index.ts";
import { compileMessage } from "./recursive-check.ts";

const logsResult = compileMessage(LogsResultSchema);

export function canWaitForLogs(state: LogState) {
  return state === "idle" || state === "starting" || state === "active";
}

export function formatLogCursor(
  windowId: string,
  generation: number,
  sequence: number,
  sessionId: string | undefined,
) {
  return `log_${windowId}.${generation}.${sequence}${sessionId ? `.${sessionId}` : ""}`;
}

interface LogPosition {
  windowId: string;
  generation: number;
  sequence: number;
  sessionId: string | undefined;
}

export function parseLogCursor(raw: string): LogPosition | undefined {
  const fields = /^log_([0-9a-f]{24})\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\.([\w-]+))?$/.exec(raw);
  if (!fields?.[1]) return;
  const generation = Number(fields[2]);
  const sequence = Number(fields[3]);
  if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(sequence)) return;
  return { windowId: fields[1], generation, sequence, sessionId: fields[4] };
}

function compatibleCursor(cursor: LogPosition | undefined, end: LogPosition) {
  return cursor && cursor.windowId === end.windowId && cursor.generation === end.generation;
}

export function matchesLogs(params: LogsParams, value: unknown): value is LogsResult {
  if (!logsResult.Check(value)) return false;
  const { sources, entries, hasMore, endCursor, until } = value;
  if (params.device !== undefined && params.device !== value.deviceId) return false;
  if (params.until !== undefined && params.until !== until) return false;
  const end = parseLogCursor(endCursor);
  const limit = parseLogCursor(until);
  const after = params.after === undefined ? undefined : parseLogCursor(params.after);
  if (!end || !limit || !compatibleCursor(limit, end) || limit.sessionId !== end.sessionId)
    return false;
  if (params.after !== undefined && !compatibleCursor(after, end)) return false;
  if (after?.sessionId && !params.app && after.sessionId !== end.sessionId) return false;
  if (end.sequence < (after?.sequence ?? 0) || end.sequence > limit.sequence) return false;
  const more = end.sequence < limit.sequence;
  if (hasMore !== more || (more && !entries.length)) return false;
  if ((params.mark || params.clear || params.launch) && entries.length) return false;
  if (params.launch !== value.launched?.appId) return false;
  if (params.launch && (end.sessionId || value.state !== "active")) return false;
  if (value.filteredThrough) {
    const through = Math.max(value.filteredThrough.app, value.filteredThrough.system);
    if (
      params.exportAt === undefined ||
      !more ||
      through <= end.sequence ||
      through > limit.sequence
    )
      return false;
  }

  const scope = params.clear || params.launch ? "all" : (params.scope ?? DEFAULT_LOG_SCOPE);
  if (scope !== "all" && sources.length !== 1) return false;
  const apps = new Map<string, Extract<LogSource, { sessionId: string }>>();
  let system = false;
  let unbound = false;
  for (const source of sources) {
    if ("sessionId" in source) {
      if (scope === "system" || apps.has(source.sessionId)) return false;
      apps.set(source.sessionId, source);
    } else if (source.source === "app") {
      if (scope !== "all" || unbound) return false;
      unbound = true;
    } else {
      if (scope === "app" || system) return false;
      system = true;
    }
    if (scope !== "all" && value.state !== source.state) return false;
  }
  if (scope !== "app" && !system) return false;
  if (params.launch && !unbound) return false;
  if (scope === "app" && (!end.sessionId || !apps.has(end.sessionId))) return false;
  let previous = after?.sequence ?? 0;
  for (const entry of entries) {
    if (entry.sequence <= previous || entry.sequence > end.sequence) return false;
    previous = entry.sequence;
    if ("sessionId" in entry) {
      const source = apps.get(entry.sessionId);
      if (!source || entry.pid !== source.pid || entry.appId !== source.appId) return false;
    } else if (entry.source === "app" ? !unbound : !system) return false;
  }
  return value.gaps.every((gap) => {
    const resume = parseLogCursor(gap.resumeCursor);
    if (!resume || !compatibleCursor(resume, end) || resume.sequence <= (after?.sequence ?? 0))
      return false;
    if (resume.sequence > end.sequence && gap.reason !== "evicted") return false;
    if (gap.source === "system") return system && !resume.sessionId;
    if (scope === "all" && gap.reason === "evicted")
      return (apps.size > 0 || unbound) && !("sessionId" in gap) && !resume.sessionId;
    if (!("sessionId" in gap)) return unbound && !resume.sessionId;
    return resume.sessionId === gap.sessionId && apps.has(gap.sessionId);
  });
}
