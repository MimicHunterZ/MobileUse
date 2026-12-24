import { globalOptions } from "./definitions/options.ts";
import type { CommandSpec, Option } from "./definitions/types.ts";

export function optionUsage(option: Option) {
  return option.kind === "flag" ? `--${option.name}` : `--${option.name} ${option.value.syntax}`;
}

export function renderUsages(path: string, spec: CommandSpec): string[] {
  return spec.usages.map(({ args, options }) =>
    [
      path,
      ...args.map((arg) => (arg.optional ? `[${arg.syntax}]` : arg.syntax)),
      ...[...spec.options, ...options]
        .filter((option) => !globalOptions.some((shared) => option.name === shared.name))
        .map((option) => `[${optionUsage(option)}]`),
    ].join(" "),
  );
}
