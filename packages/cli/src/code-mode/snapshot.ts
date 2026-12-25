import { type FindCriteria, findNodes } from "@mimichunterz/mobileuse-daemon";
import { type ScriptOptions, scriptArgs, scriptOptions } from "../argv.ts";
import { parseFind } from "../commands/find.ts";
import type { Execution } from "./execution.ts";

export async function snapshot(execution: Execution, options: ScriptOptions) {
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
