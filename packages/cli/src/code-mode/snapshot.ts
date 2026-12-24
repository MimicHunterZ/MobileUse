import { type FindCriteria, findNodes } from "@mimichunterz/mobileuse-mused";
import type { TreeGetParams } from "@mimichunterz/mobileuse-protocol";
import { scriptArgs, scriptOptions } from "../argv.ts";
import { parseFind } from "../commands/find.ts";
import type { Execution } from "./execution.ts";

export type TreeOptions = Pick<TreeGetParams, "device" | "app" | "lock"> & {
  ref?: string;
  timeout?: string;
};

export async function snapshot(execution: Execution, options: [options?: TreeOptions | undefined]) {
  const data = await execution.call("tree", [], options);
  if (!("tree" in data)) throw new Error("Expected a JSON tree");
  return {
    ...data,
    find(...criteria: [criteria: FindCriteria]) {
      const args = scriptArgs("find", [], scriptOptions("find", criteria), "local");
      if (args.path !== "find") throw new Error("Unexpected command path");
      return findNodes(data.tree, parseFind(args));
    },
  };
}
