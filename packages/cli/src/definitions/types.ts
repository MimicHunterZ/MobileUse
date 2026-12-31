import type { DeviceKey, InputParams, TreeFormat } from "@mimichunterz/mobileuse-protocol";

// The manual reads the source schemas before build. Use their values here
// because TypeBox symbols differ in source and bundled declarations.
type Protocol = typeof import("@mimichunterz/mobileuse-protocol");
export type MillisecondRange = Pick<Protocol["GestureDurationSchema"], "minimum" | "maximum">;
export type CommandProtocol = Pick<
  Protocol,
  | "DEFAULT_INPUT_FORMAT"
  | "DEFAULT_TREE_FORMAT"
  | "InputFormats"
  | "GestureDirections"
  | "GestureEndActions"
  | "EvalRuntimes"
  | "EvalThreads"
  | "LogLevels"
> & {
  DeviceKeySchema: { anyOf: readonly { const: DeviceKey }[] };
  TreeFormatSchema: { anyOf: readonly { const: TreeFormat }[] };
  GestureDurationSchema: MillisecondRange;
  GestureDelaySchema: MillisecondRange;
};

export interface ValueType {
  syntax: string;
  unit?: "ms";
  numeric?: true;
  label?: string;
  minLength?: number;
  parse?: (raw: string) => unknown;
  duration?: "timeout" | "ttl" | "since";
  description: string;
}

export type Option = {
  name: string;
  alias?: string;
  description: string;
} & (
  | { kind: "flag" }
  | {
      kind: "value";
      multiple?: true;
      value: ValueType;
      env?: string;
      default?: string;
      runtimeDefault?: string;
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
    | { format: "jsonl"; result: "logs"; fields: Readonly<Record<string, string>> }
    | { format: "dynamic"; result: "run" | "skill install" | "setup android"; description: string }
    | {
        format: "tree";
        result: "tree";
        fields: Readonly<Record<string, string>>;
      }
    | {
        format: "json";
        result:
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
