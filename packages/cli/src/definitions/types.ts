import type { InputParams } from "@mimichunterz/mobileuse-protocol";

export interface ValueType {
  syntax: string;
  unit?: "ms";
  label?: string;
  minLength?: number;
  parse?: (raw: string) => unknown;
  duration?: "timeout" | "ttl" | "interval";
  description: string;
}

export type Option = {
  name: string;
  alias?: string;
  scriptName?: string | false;
  description: string;
} & (
  | { kind: "flag" }
  | {
      kind: "value";
      value: ValueType;
      env?: string;
      inheritEnv?: (flags: {
        values: Readonly<Record<string, string | undefined>>;
        booleans: ReadonlySet<string>;
      }) => boolean;
      default?: string;
      runtimeDefault?: string;
      required?: true;
    }
);

export interface Usage {
  note?: string;
  args: readonly (ValueType & { optional?: boolean; alternative?: Option })[];
  options: readonly Option[];
}

export interface CommandSpec {
  summary: string;
  options: readonly Option[];
  usages: readonly [Usage, ...Usage[]];
  conditions: readonly string[];
  output:
    | { format: "dynamic"; result: "run" | "skill install" | "logs export"; description: string }
    | {
        format: "tree";
        result: "tree";
        fields: Readonly<Record<string, string>>;
      }
    | {
        format: "json";
        result:
          | "logs"
          | "locks"
          | "unlock"
          | "lock"
          | "devices"
          | "apps"
          | "find"
          | "eval"
          | "locate"
          | "daemon status"
          | "daemon stop";
        offline?: Readonly<Record<string, boolean>>;
        fields: Readonly<Record<string, string>>;
      }
    | {
        format: "input";
        result: InputParams["action"];
        fields: Readonly<Record<string, readonly [string, string]>>;
      };
  constraints: readonly string[];
}

export function commandOptions<S extends CommandSpec>(
  spec: S,
): (S["options"][number] | S["usages"][number]["options"][number])[] {
  return [...spec.options, ...spec.usages.flatMap((usage) => usage.options)];
}

export function choice<T extends string>(values: readonly T[], description: string) {
  return {
    syntax: values.join("|"),
    description,
    parse: (raw: string) => values.find((value) => raw === value),
  };
}
