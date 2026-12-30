import { createCommands } from "../../packages/cli/src/definitions/commands.ts";
import { failureEnvelope, successEnvelope } from "../../packages/cli/src/definitions/envelope.ts";
import { globalOptions, queryOptions } from "../../packages/cli/src/definitions/options.ts";
import {
  type CommandSpec,
  commandOptions,
  type Option,
} from "../../packages/cli/src/definitions/types.ts";
import { ERROR_EXIT_CODES, SUCCESS_EXIT_CODE } from "../../packages/cli/src/exit-codes.ts";
import { optionUsage, renderUsages } from "../../packages/cli/src/help.ts";
import { CLI_VERSION } from "../../packages/cli/src/version.ts";
import {
  DEFAULT_LOCK_TTL_MS,
  DURATION_UNITS,
} from "../../packages/mobileuse-daemon/src/duration-units.ts";
import { MAX_RPC_TIMEOUT_MS } from "../../packages/rpc/src/limits.ts";
import * as protocol from "../../protocol/schema/index.ts";

export const commands = createCommands(protocol);

function code(value: string) {
  return `\`${value}\``;
}

function table(headers: string[], rows: string[][]) {
  const row = (cells: string[]) =>
    `| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`;
  return [row(headers), row(headers.map(() => "---")), ...rows.map(row)].join("\n");
}

function optionLabel(option: Option) {
  return code([option.alias, optionUsage(option)].filter(Boolean).join(", "));
}

function optionDescription(option: Option) {
  if (option.kind === "flag") return option.description;
  const { value } = option;
  if (value.duration) {
    const units = [...DURATION_UNITS.keys()].map(code).join("、");
    const limit = value.duration === "timeout" ? `，最多 ${code(`${MAX_RPC_TIMEOUT_MS}ms`)}` : "";
    return `${option.description}（${value.description} ${units}${limit}）`;
  }
  return `${option.description}（${value.description}）`;
}

function optionDefault(option: Option) {
  if (option.kind === "flag") return "关闭";
  if (option.value.duration === "ttl")
    return `由 mobileuse-daemon 决定，当前为 ${code(`${DEFAULT_LOCK_TTL_MS / 60_000}m`)}`;
  return option.default === undefined ? (option.runtimeDefault ?? "—") : code(option.default);
}

function globals() {
  const owners = Object.entries(commands).map(([path, spec]) => ({
    path,
    options: commandOptions(spec),
  }));
  return table(
    ["参数", "环境变量", "默认值", "适用命令", "说明"],
    globalOptions.map((option) => {
      const paths = owners.filter(({ options }) =>
        options.some((candidate) => candidate === option),
      );
      const scope =
        queryOptions.some(({ name }) => name === option.name) || paths.length === owners.length
          ? "全部"
          : paths.map(({ path }) => code(path)).join("、");
      return [
        optionLabel(option),
        "env" in option ? code(option.env) : "—",
        optionDefault(option),
        scope,
        optionDescription(option),
      ];
    }),
  );
}

function commonOutput() {
  const success = successEnvelope("help", {}, 0);
  const failure = failureEnvelope(
    "find",
    { code: "INVALID_ARGS", message: "", data: undefined },
    0,
  );
  const fields = (object: object) => Object.keys(object).map(code).join("、");
  return [
    `成功的 JSON 信封包含 ${fields(success)}。所有命令失败时均返回 JSON，包含 ${fields(failure)}。`,
    `错误对象含 ${fields(failure.error)}，可选的 \`error.data\` 提供额外信息。\`meta.schema\` 为 ${code(success.meta.schema)}，\`meta.ms\` 为本次调用耗时（毫秒）。`,
    `退出码 ${SUCCESS_EXIT_CODE} 表示成功。非零退出码见[退出码对照表](references/errors.md#退出码)。`,
  ].join("\n\n");
}

function exitCodes() {
  const errors = Object.entries(ERROR_EXIT_CODES);
  const exits = [...new Set(errors.map(([, exit]) => exit))].sort((a, b) => a - b);
  return table(
    ["退出码", "错误码"],
    [
      [String(SUCCESS_EXIT_CODE), "成功"],
      ...exits.map((exit) => [
        String(exit),
        errors
          .filter(([, n]) => n === exit)
          .map(([name]) => code(name))
          .join("、"),
      ]),
    ],
  );
}

interface Schema {
  $id?: string;
  type?: string;
  const?: unknown;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  items?: Schema;
  anyOf?: readonly Schema[];
}

type JsonOutput = Extract<CommandSpec["output"], { format: "json" | "tree" | "jsonl" }>;
const results = {
  lock: protocol.LockViewSchema,
  locks: protocol.LockListResultSchema,
  unlock: protocol.LockReleaseResultSchema,
  devices: protocol.DevicesListResultSchema,
  apps: protocol.AppsListResultSchema,
  "daemon status": protocol.DaemonStatusResultSchema,
  "daemon stop": protocol.DaemonStopResultSchema,
  find: protocol.FindResultSchema,
  eval: protocol.EvalResultSchema,
  tree: protocol.TreeGetJsonResultSchema,
  logs: protocol.LogRecordSchema,
  locate: protocol.LocateResultSchema,
} satisfies Record<JsonOutput["result"], Schema>;

function locationFields() {
  function describe(schema: Schema): string {
    if (schema.items) return `${describe(schema.items)}[]`;
    if (schema.anyOf) return schema.anyOf.map(describe).join(" | ");
    if (schema.properties) {
      return `{ ${Object.entries(schema.properties)
        .map(([key, field]) => `${key}: ${describe(field)}`)
        .join(", ")} }`;
    }
    if (schema.const !== undefined) return String(schema.const);
    if (!schema.type) throw new Error("Missing source location field type");
    return schema.type;
  }

  const rows = protocol.LocateResultSchema.properties.location.anyOf.map((branch) => {
    const { properties } = branch;
    const required: readonly string[] = branch.required ?? [];
    const fields = Object.entries(properties)
      .filter(([name]) => name !== "kind" && name !== "resolution")
      .map(([name, field]) => {
        const optional = required.includes(name) ? "" : "?";
        return code(`${name}${optional}: ${describe(field)}`);
      });
    return [
      code(properties.kind.const),
      "resolution" in properties ? code(properties.resolution.const) : "—",
      fields.join("、"),
    ];
  });
  return table(["location.kind", "resolution", "其他字段（? 表示可选）"], rows);
}

function outputFields(output: JsonOutput) {
  const { result, fields } = output;
  const offline = output.format === "json" ? output.offline : undefined;
  const rows: string[][] = [];
  function visit(schema: Schema, prefix: string, condition?: string) {
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      const path = prefix + key;
      const description = fields[path];
      if (!description) throw new Error(`Missing output description for ${result}: ${path}`);
      const item = field.items ?? field;
      const type = item.anyOf
        ? [...new Set(item.anyOf.map((variant) => variant.const ?? variant.type))].join(" | ")
        : item.const === undefined
          ? item.type
          : typeof item.const;
      if (!type) throw new Error(`Missing output type for ${result}: ${path}`);
      rows.push([
        code(output.format === "jsonl" ? path : `data.${path}`),
        code(field.items ? `${type}[]` : type),
        offline && !(key in offline)
          ? "已连接"
          : schema.required?.includes(key)
            ? (condition ?? "必有")
            : "可选",
        description,
      ]);
      if (result === "tree" || result === "locate") continue;
      if (field.items?.properties) visit(field.items, `${path}[].`);
      if (field.properties) visit(field, `${path}.`);
      for (const variant of field.anyOf ?? []) {
        if (variant.properties) visit(variant, `${path}.`, `${code(key)} 非空`);
      }
    }
  }
  visit(results[result], "");
  if (result === "eval") {
    const states = protocol.EvalErrorDataSchema.properties.execution.anyOf.map(
      (item) => item.const,
    );
    rows.push([code("error.data.execution"), code(states.join(" | ")), "失败时", "片段执行状态"]);
  }
  if (offline) {
    for (const [key, value] of Object.entries(offline)) {
      if (Object.hasOwn(results[result].properties, key)) continue;
      const description = fields[key];
      if (!description) throw new Error(`Missing output description for ${result}: ${key}`);
      rows.push([code(`data.${key}`), code(typeof value), "未连接", description]);
    }
  }
  return table(["字段", "类型", "出现条件", "含义"], rows);
}

function inputOutput({ result, fields }: Extract<CommandSpec["output"], { format: "input" }>) {
  const variants: Record<string, Schema>[] = protocol.InputResultSchema.anyOf
    .map(({ properties }) => properties)
    .filter((properties) => {
      if ("action" in properties) return properties.action.const === result;
      if ("key" in properties) return result === "key";
      return "point" in fields;
    });
  const rows = Object.entries(fields).map(([name, [condition, description]]) => {
    const types = new Set<string>();
    for (const properties of variants) {
      const field = properties[name];
      if (!field) continue;
      for (const item of field.anyOf ?? [field]) {
        const type = field.properties
          ? `{ ${Object.entries(field.properties)
              .map(([key, value]) => `${key}: ${value.type}`)
              .join(", ")} }`
          : name === "via" && field.anyOf && result !== "key"
            ? item.type
            : (item.const ?? item.type);
        if (typeof type !== "string" || !type)
          throw new Error(`Missing input result type for ${result}: ${name}`);
        types.add(type);
      }
    }
    if (!types.size) throw new Error(`Missing input result field for ${result}: ${name}`);
    return [code(`data.${name}`), code([...types].join(" | ")), condition, description];
  });
  return table(["字段", "类型或取值", "出现条件", "含义"], rows);
}

function inputFailures(fields: (keyof protocol.InputErrorData)[]) {
  const rows = protocol.InputErrorDataSchema.anyOf
    .filter(
      ({ properties }) =>
        !fields.includes("completedTaps") ||
        properties.delivery.const === "not_sent" ||
        !("not" in properties.release),
    )
    .map(({ properties, required }) =>
      fields.map((name) => {
        const field = properties[name];
        if ("not" in field) return "不返回";
        const variants: readonly Schema[] = "anyOf" in field ? field.anyOf : [field];
        const requiredFields: readonly string[] = required ?? [];
        const values = variants.map((variant) => code(String(variant.const))).join(" 或 ");
        return requiredFields.includes(name) ? values : `可选，${values}`;
      }),
    );
  return table(
    fields.map((name) => code(`error.data.${name}`)),
    rows,
  );
}

function reference(path: string, spec: CommandSpec, source: string) {
  const args = new Set(spec.usages.flatMap((usage) => usage.args));
  const local = commandOptions(spec).filter(
    (option) => !globalOptions.some((shared) => shared === option),
  );
  const parameters = [
    ...Array.from(args, (arg) => [
      arg.label ? `${arg.label} ${code(arg.syntax)}` : code(arg.syntax),
      arg.description,
      arg.alternative
        ? "二选一"
        : arg.optional
          ? "可省略"
          : spec.usages.every((usage) => usage.args.includes(arg))
            ? "必填"
            : "对应形式必填",
    ]),
    ...local.map((option) => [
      optionLabel(option),
      optionDescription(option),
      [...args].some((arg) => arg.alternative === option) ? "二选一" : optionDefault(option),
    ]),
  ];
  return `${[
    `# ${path}`,
    spec.summary,
    "## 用法",
    ["```text", ...renderUsages(path, spec).map((usage) => `mobileuse ${usage}`), "```"].join("\n"),
    ...(parameters.length ? ["## 参数", table(["参数", "含义", "默认值"], parameters)] : []),
    "## 使用条件与约束",
    ...spec.conditions,
    ...spec.constraints,
    "## 输出",
    ...(spec.output.format === "dynamic"
      ? [spec.output.description]
      : spec.output.format === "input"
        ? [
            "成功时按 `--format` 输出。使用 `--format json` 时返回以下字段。",
            inputOutput(spec.output),
            ...(spec.output.result === "doubletap"
              ? [
                  "双击失败时，按发送和释放状态核对已完成的点击次数。",
                  inputFailures(["delivery", "release", "completedTaps"]),
                ]
              : []),
          ]
        : [
            spec.output.format === "jsonl"
              ? "stdout 每行一条 JSON 记录，无匹配时为空。错误 JSON 写入 stderr。"
              : spec.output.format === "tree"
                ? "成功时按 `--format` 输出。以下为 `--format json` 的字段，所有格式失败时均返回错误 JSON。"
                : "成功时返回 JSON。",
            ...(spec.output.format === "json" && spec.output.offline
              ? [`未连接时 ${code("data")} 为 ${code(JSON.stringify(spec.output.offline))}。`]
              : []),
            outputFields(spec.output),
            ...(spec.output.result === "locate" ? [locationFields()] : []),
          ]),
    source.trimEnd(),
  ].join("\n\n")}\n`;
}

export function renderSkill(read: (path: string) => string) {
  const files = new Map<string, string>();
  const index = [];
  const errors = "references/errors.md";
  const owners = new Map([[errors, "错误处理"]]);
  files.set(errors, `${read(errors).trimEnd()}\n\n## 退出码\n\n${exitCodes()}\n`);
  for (const [path, spec] of Object.entries(commands)) {
    const page = `references/${path.replaceAll(" ", "-")}.md`;
    const owner = owners.get(page);
    if (owner) throw new Error(`${page}: conflicting pages "${owner}" and "${path}"`);
    owners.set(page, path);
    index.push(`- [${path}](${page}) ${spec.summary}`);
    files.set(page, reference(path, spec, read(page)));
  }
  files.set(
    "SKILL.md",
    `${[
      read("SKILL.md")
        .replace("{{CLI_VERSION}}", CLI_VERSION)
        .replace("{{PROTOCOL_VERSION}}", String(protocol.PROTOCOL_VERSION))
        .trimEnd(),
      "## 全局参数与环境变量",
      globals(),
      "## 输出与退出码",
      commonOutput(),
      "### 输入失败回执",
      inputFailures(["delivery", "release"]),
      "## 命令索引",
      index.join("\n"),
    ].join("\n\n")}\n`,
  );
  return files;
}
