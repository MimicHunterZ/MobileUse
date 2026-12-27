import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { appHistoryPredicate } from "./ios.ts";

it.runIf(process.platform === "darwin")(
  "keeps old, renamed and shared executable paths while restricting system apps",
  () => {
    const root = "/data/Containers/Bundle/Application";
    const old = `${root}/one/Console.app/Host`;
    const shared = `${root}/two/Console.app/Host`;
    const renamed = `${root}/three/Renamed.app/Host`;
    const settings = "/Applications/Preferences.app/Preferences";
    const calendar = "/Applications/Calendar.app/Calendar";
    const paths = new Map([
      [shared, "second"],
      [renamed, "first"],
      [settings, "settings"],
      [calendar, "calendar"],
    ]);
    const predicate = appHistoryPredicate(paths, ["first", "removed", "settings"]);
    const script = `import Foundation
let predicate = NSPredicate(format: CommandLine.arguments[1])
for path in CommandLine.arguments.dropFirst(2) where predicate.evaluate(with: ["processImagePath": path]) {
  print(path)
}`;
    const result = execFileSync(
      "xcrun",
      ["swift", "-e", script, predicate, old, shared, renamed, settings, calendar],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(result.trim().split("\n")).toEqual([old, shared, renamed, settings]);
  },
  // The first Swift invocation builds the Foundation module cache on a clean runner.
  35_000,
);
