import * as protocol from "@mimichunterz/mobileuse-protocol";
import { createCommands } from "./commands.ts";

export const commands = createCommands(protocol);

const cliOnly = [
  "daemon status",
  "daemon stop",
  "skill install",
  "logs export",
  "run",
] as const satisfies readonly (keyof typeof commands)[];

export type RemotePath = Exclude<keyof typeof commands, (typeof cliOnly)[number]>;

export function isRemotePath(value: unknown): value is RemotePath {
  return (
    typeof value === "string" &&
    Object.hasOwn(commands, value) &&
    !cliOnly.some((name) => name === value)
  );
}
