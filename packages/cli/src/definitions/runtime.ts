import * as protocol from "@mimichunterz/mobileuse-protocol";
import { createCommands } from "./commands.ts";
import { gestureDirection } from "./gestures.ts";
import { inputFormatOption } from "./input.ts";

export const direction = gestureDirection(protocol);
export const inputFormat = inputFormatOption(protocol);
export const commands = createCommands(protocol);
