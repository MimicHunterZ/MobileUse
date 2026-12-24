import * as protocol from "@mimichunterz/mobileuse-protocol";
import { createCommands } from "./commands.ts";
import { evalOptions } from "./eval.ts";
import { gestureDirection } from "./gestures.ts";
import { inputFormatOption } from "./input.ts";
import { treeFormatOption } from "./tree.ts";

export const evalFlags = evalOptions(protocol);
export const direction = gestureDirection(protocol);
export const treeFormat = treeFormatOption(protocol);
export const inputFormat = inputFormatOption(protocol);
export const commands = createCommands(protocol);
