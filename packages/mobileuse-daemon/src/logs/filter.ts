import {
  type LogEntry,
  LogLevels,
  type LogsParams,
  type Platform,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

type Match = (entry: LogEntry) => boolean;
interface Term {
  key?: string;
  matches: Match;
}

function invalid(message: string): never {
  throw new RpcProtocolError("INVALID_ARGS", `Invalid log filter: ${message}`);
}

function application(entry: LogEntry) {
  return (entry.source === "app" && entry.appId) || entry.process || "";
}

function logcatLine(entry: LogEntry) {
  const date = new Date(Number(entry.deviceTime) * 1000);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  const time = local.toISOString().slice(0, 23).replace("T", " ");
  const priority = entry.level === "fatal" ? "A" : entry.nativeLevel;
  return `${time} ${entry.pid}-${entry.tid} ${entry.tag} ${application(entry)} ${priority}: ${entry.message}`;
}

type Field = (entry: LogEntry) => string;
const logcatFields = new Map<string, Field>([
  ["line", logcatLine],
  ["tag", (entry) => entry.tag ?? ""],
  ["package", application],
  ["process", (entry) => entry.process ?? ""],
  ["message", (entry) => entry.message],
]);

function textCondition(
  field: Field,
  op: string,
  value: string,
  matchCase: boolean | undefined,
): Match {
  if (op === "~") {
    const pattern = new RegExp(value, matchCase ? "u" : "iu");
    return (entry) => pattern.test(field(entry));
  }
  const expected = matchCase ? value : value.toLowerCase();
  return (entry) => {
    const actual = matchCase ? field(entry) : field(entry).toLowerCase();
    return op === "=" ? actual === expected : actual.includes(expected);
  };
}

const firebase =
  /^(AppInstallOperation|AppInvite(Activity|Agent|Analytics|Logger)|BackgroundTask|ClassMapper|Connection|DataOperation|EventRaiser|FA|Firebase(AppIndex|Database|InstanceId|Messaging|RemoteConfig)|NetworkRequest|Persistence|PersistentConnection|RepoOperation|RunLoop|StorageTask|SyncTree|Transaction|WebSocket)$/;

function projectFilter(params: LogsParams): Match {
  const ids = params.projectApps?.split(",").map((id) => id.trim());
  if (!ids?.length || ids.some((id) => !id)) invalid("package:mine requires --project-apps");
  return (entry) =>
    ids.includes(application(entry)) ||
    ((entry.level === "error" || entry.level === "fatal") &&
      ids.some((id) => entry.message.includes(id)));
}

function logcatCondition(key: string, op: string, value: string, params: LogsParams): Match {
  if (key === "name") return () => true;
  const field = logcatFields.get(key);
  if (field) return textCondition(field, op, value, params.matchCase);
  if (key === "age" && !op) {
    const parts = /^(\d+)([smhd])$/.exec(value);
    const unit = parts?.[2];
    if (!unit) invalid("age expects an integer followed by s, m, h or d");
    const ms =
      Number(parts[1]) *
      (unit === "s" ? 1000 : unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000);
    return (entry) => Number(entry.deviceTime) * 1000 >= (params.exportAt ?? Date.now()) - ms;
  }
  if (key === "is" && !op) {
    if (value === "crash")
      return ({ level, tag, message }) =>
        (level === "error" && tag === "AndroidRuntime" && message.startsWith("FATAL EXCEPTION")) ||
        (level === "fatal" && (tag === "DEBUG" || tag === "libc"));
    if (value === "stacktrace") return ({ message }) => /\n\s*at .+\(.+\)\n/.test(message);
  }
  if ((key === "level" || key === "is") && op !== "~") {
    const level = value.toLowerCase();
    const threshold = LogLevels.findIndex(
      (item) => item === (level === "assert" ? "fatal" : level),
    );
    if (threshold >= 0)
      return key === "is" || op === "="
        ? (entry) => entry.level === LogLevels[threshold]
        : (entry) => LogLevels.indexOf(entry.level) >= threshold;
  }
  invalid(`unexpected ${key}${op}:${value}`);
}

const xcodeFields = new Map<string, Field>([
  ["message", (entry) => entry.message],
  ["process", (entry) => entry.process ?? ""],
  ["library", (entry) => entry.library ?? ""],
  ["subsystem", (entry) => entry.subsystem ?? ""],
  ["category", (entry) => entry.category ?? ""],
]);

function consoleType(entry: LogEntry) {
  if (entry.stdio) return "stdio";
  const native = entry.nativeLevel.toLowerCase();
  return native === "default" || native === "release" ? "notice" : native;
}

function xcodeCondition(key: string, op: string, value: string, params: LogsParams): Match {
  const field = xcodeFields.get(key);
  if (field) return textCondition(field, op, value, params.matchCase);
  if (op === "~") invalid(`${key} does not accept a regular expression`);
  if (key === "pid" || key === "tid") {
    if (!/^(?:\d+|0x[\da-f]+)$/i.test(value) || !Number.isSafeInteger(Number(value)))
      invalid(`${key} expects a decimal or hexadecimal identifier`);
    const id = Number(value);
    return (entry) => entry[key] === id;
  }
  const type = value.toLowerCase();
  if (!["debug", "info", "notice", "error", "fault", "stdio"].includes(type))
    invalid(`unknown Xcode console type ${value}`);
  return (entry) => consoleType(entry) === type;
}

const logcatPrefix = /^(-?)(tag|package|process|message|line|name|age|level|is)([~=]?):/;
const xcodePrefix = /^(-?)(pid|tid|process|library|subsystem|category|message|type)([~=]?):/i;

function parse(query: string, params: LogsParams, platform: Platform) {
  const ios = platform === "ios";
  const prefixPattern = ios ? xcodePrefix : logcatPrefix;
  const condition = ios ? xcodeCondition : logcatCondition;
  const tokens = query.match(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[()&|]|[^\s()&|"']+|["']/g) ?? [];
  let index = 0;

  function atom(): Term {
    const token = tokens[index++];
    if (token === "(") {
      const term = group();
      if (tokens[index++] !== ")") invalid("missing )");
      return term;
    }
    if (!token || /^[)&|]$/.test(token)) invalid("expected a search term");
    const prefix = prefixPattern.exec(token);
    const key = prefix?.[2]?.toLowerCase() ?? (ios ? "message" : "line");
    const op = prefix?.[3] ?? "";
    const exclude = prefix ? Boolean(prefix[1]) : ios && token.startsWith("-");
    const raw = token.slice(prefix?.[0].length ?? (exclude ? 1 : 0)) || tokens[index++];
    if (!raw || /^[()&|"']$/.test(raw)) invalid("missing or unterminated value");
    const value = /^['"]/.test(raw) ? raw.slice(1, -1).replace(/\\(["'])/g, "$1") : raw;
    if (prefix?.[0] === "package:" && value === "mine") return { matches: projectFilter(params) };
    const isFirebase = key === "is" && !op && value === "firebase";
    const matches: Match = isFirebase
      ? ({ tag }) => firebase.test(tag ?? "")
      : condition(key, op, value, params);
    if (exclude) return { matches: (entry) => !matches(entry) };
    if (!prefix) return { matches };
    if (isFirebase) return { key: "tag", matches };
    if (key === "is" && value !== "crash" && value !== "stacktrace")
      return { key: "level", matches };
    return { key, matches };
  }

  function combine(operator: "&" | "|", next: () => Term): Term {
    const first = next();
    if (tokens[index] !== operator) return first;
    const terms = [first];
    while (tokens[index] === operator) {
      index++;
      terms.push(next());
    }
    return {
      matches:
        operator === "&"
          ? (entry) => terms.every((term) => term.matches(entry))
          : (entry) => terms.some((term) => term.matches(entry)),
    };
  }

  // Whitespace binds less tightly than explicit operators. Positive keys share an OR group.
  function group(): Term {
    const terms: Term[] = [];
    while (index < tokens.length && tokens[index] !== ")") {
      terms.push(combine("|", () => combine("&", atom)));
    }
    if (!terms[0]) invalid("empty expression");
    if (terms.length === 1) return terms[0];
    const clauses = [...Map.groupBy(terms, (term, i) => term.key ?? i).values()];
    return {
      matches: (entry) => clauses.every((choices) => choices.some((term) => term.matches(entry))),
    };
  }

  const { matches } = group();
  if (index !== tokens.length) invalid("unexpected )");
  return matches;
}

export function logFilter(params: LogsParams, platform: Platform): Match | undefined {
  if (platform === "ios" && params.projectApps) invalid("--project-apps requires Android");
  if (params.filter === undefined) {
    if (params.projectApps || params.matchCase) invalid("options require --filter");
    return;
  }
  try {
    return parse(params.filter, params, platform);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) invalid(error.message);
    throw error;
  }
}
