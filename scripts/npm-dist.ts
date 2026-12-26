import { accessSync, constants } from "node:fs";
import { join } from "node:path";

export function checkDist(dist: string) {
  for (const file of [
    "bin.mjs",
    "daemon-bin.mjs",
    "mobileuse-indigo",
    "mobileuse-orientation",
    "mobileuse-console",
  ]) {
    accessSync(join(dist, file), constants.X_OK);
  }
  for (const file of [
    "index.mjs",
    "index.d.mts",
    "worker.mjs",
    "adb-watch.mjs",
    "log-watch.mjs",
    "mobileuse-drag.jar",
  ]) {
    accessSync(join(dist, file), constants.R_OK);
  }
}
