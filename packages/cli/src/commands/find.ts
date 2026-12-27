import type { FindParams } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";
import { commands } from "../definitions/runtime.ts";

export function parseFind(args: CommandArgs<"find">): FindParams {
  const [text] = args.operands;
  const { class: className, id: testId, ...params } = args.values;
  if (text === undefined && className === undefined && testId === undefined) {
    throw new RpcProtocolError("INVALID_ARGS", commands.find.constraints[0]);
  }
  return {
    ...params,
    ...(text !== undefined ? { text } : {}),
    ...(className !== undefined ? { className } : {}),
    ...(testId !== undefined ? { testId } : {}),
  };
}
