import * as protocol from "@mimichunterz/mobileuse-protocol";
import { createCommands } from "./commands.ts";

export const commands = createCommands(protocol);

export const inputActions: ReadonlySet<string> = new Set(
  Object.values(commands)
    .filter(({ output }) => output.format === "input")
    .map(({ output }) => output.result),
);
