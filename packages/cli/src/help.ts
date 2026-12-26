import { globalOptions } from "./definitions/options.ts";
import type { CommandSpec, Option } from "./definitions/types.ts";

export function optionUsage(option: Option) {
  return option.kind === "flag" ? `--${option.name}` : `--${option.name} ${option.value.syntax}`;
}

export function renderUsages(path: string, spec: CommandSpec): string[] {
  return spec.usages.map(({ args, options, note }) => {
    const local = [...options, ...spec.options].filter(
      (option) =>
        !args.some((arg) => arg.alternative === option) &&
        !globalOptions.some((shared) => option.name === shared.name),
    );
    const times = local.flatMap((option) =>
      option.kind === "value" && option.value.unit === "ms" && option.default !== undefined
        ? [option.default]
        : [],
    );
    return [
      path,
      ...args.map((arg) => {
        if (arg.alternative) return `<${arg.syntax}|${optionUsage(arg.alternative)}>`;
        return arg.optional ? `[${arg.syntax}]` : arg.syntax;
      }),
      ...(note ? [`(${note})`] : []),
      ...local.map((option) =>
        option.kind === "value" && option.required
          ? optionUsage(option)
          : `[${optionUsage(option)}]`,
      ),
      ...(times.length ? [`(default${times.length === 1 ? "" : "s"} ${times.join(", ")} ms)`] : []),
    ].join(" ");
  });
}
