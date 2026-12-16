import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";

export {
  assertSnapshotIntegrity,
  checkSnapshot,
  checkSnapshotView,
} from "@mimichunterz/mobileuse-snapshot-test";

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const input = readFileSync(0, "utf8");
  const args = process.argv.slice(2);
  if (args[0] === "--json") {
    checkSnapshot(JSON.parse(input).data, args.slice(1));
  } else {
    const view = parse(input, { strict: true });
    checkSnapshot(view, args);
    process.stdout.write(JSON.stringify(view));
  }
}
