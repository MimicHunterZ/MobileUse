import * as protocol from "@mimichunterz/mobileuse-protocol";
import { createCommands } from "./commands.ts";
import { evalOptions } from "./eval.ts";
import { gestureDirection } from "./gestures.ts";
import { deviceKey, inputFormatOption } from "./input.ts";
import { treeFormatOption } from "./tree.ts";

export const evalFlags = evalOptions(protocol);
export const key = deviceKey(protocol);
export const direction = gestureDirection(protocol);
export const treeFormat = treeFormatOption(protocol);
export const inputFormat = inputFormatOption(protocol);
export const commands = createCommands(protocol);
