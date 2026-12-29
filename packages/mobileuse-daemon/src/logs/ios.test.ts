import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { capturedLog } from "../../test/captured-log.ts";
import oslog from "../../test/fixtures/oslog/samples.json" with { type: "json" };
import { appHistoryPredicate } from "./ios.ts";
import { events, historyOwners, records } from "./ios-events.ts";

it("covers each recorded Console runtime", () => {
  expect(oslog.samples.map((sample) => sample.version)).toEqual(["18.5", "26.0.1", "26.5"]);
});

it.each(oslog.samples)("attributes iOS $version log batches after uninstall", (sample) => {
  const { version, firstPid, secondPid, executableUUID } = sample;
  const file = `oslog/console-${version}`;
  const first = "io.github.mimichunterz.mobileuse.console.first";
  const second = "io.github.mimichunterz.mobileuse.console.second";
  const apps = capturedLog(`${file}.plist`, sample.appsSHA256).toString();
  expect(apps).not.toContain(first);
  expect(apps).toContain(second);
  const batch = events(
    capturedLog(`${file}.ndjson`, sample.sha256).toString().trimEnd().split("\n"),
  );
  expect(batch).toHaveLength(sample.lines.length);
  expect(new Set(batch.map((event) => event.uuid))).toEqual(new Set([executableUUID]));
  expect(new Set(batch.map((event) => event.image)).size).toBe(1);
  const owner = historyOwners();
  const all = batch.flatMap((event) => records([event], new Map(), owner));
  const launches = [
    [first, firstPid],
    [second, secondPid],
  ] as const;
  const demo = all.filter((row) => row.subsystem === "org.example.console");
  for (const row of demo) {
    expect(row).toMatchObject({ source: "oslog", process: "Host", library: "Host" });
    expect(row.timestamp).toMatch(/Z$/);
  }
  expect(demo).toMatchObject(
    launches.flatMap(([app, pid]) => [
      {
        app,
        pid,
        level: "info",
        nativeLevel: "Default",
        tag: "Login",
        category: "Login",
        message: `Console-${pid} notice`,
      },
      {
        app,
        pid,
        level: "error",
        nativeLevel: "Error",
        tag: "Auth",
        category: "Auth",
        message: `Console-${pid} error\nsecond line`,
      },
    ]),
  );
});

// Synthetic event sequences exercise ordering independently of the three real
// archives. Timestamps below are mach ticks, not wall-clock comparisons.
const path = "/data/Containers/Bundle/Application/one/Console.app/Host";
const identity = {
  senderImagePath:
    "/System/Library/PrivateFrameworks/RunningBoardServices.framework/RunningBoardServices",
  subsystem: "com.apple.runningboard",
  category: "connection",
  formatString: "Identity resolved as %{public}@",
  eventMessage: "Identity resolved as application<demo.first>",
};
function line(at: number, fields: Record<string, unknown>) {
  return JSON.stringify({
    eventType: "logEvent",
    eventMessage: "notice",
    timestamp: "2026-01-03 01:02:03.004211+0800",
    processID: 17,
    bootUUID: "boot",
    processImageUUID: "host",
    processImagePath: path,
    machTimestamp: at,
    ...fields,
  });
}

it("keeps a reused PID's previous identity out of its new RunningBoard connection", () => {
  const rows = records(
    events([
      line(10, identity),
      line(11, {}),
      line(20, {
        ...identity,
        formatString: "Initializing connection",
        eventMessage: "Initializing connection",
      }),
      line(15, identity),
      line(21, {}),
      line(22, { ...identity, eventMessage: "Identity resolved as app<demo.next((null))>" }),
      line(23, {}),
      line(16, {}),
      line(24, {}),
    ]),
    new Map(),
    historyOwners(),
  );
  expect(rows.map((row) => row.app)).toEqual([
    "demo.first",
    "demo.first",
    undefined,
    undefined,
    undefined,
    "demo.next",
    "demo.next",
    undefined,
    "demo.next",
  ]);
});

it("accepts earlier identity evidence for a time window without a handshake", () => {
  const history = historyOwners();
  const paths = new Map<string, string>();
  expect(records(events([line(30, {})]), paths, history)[0]?.app).toBeUndefined();
  records(events([line(10, identity)]), paths, history);
  expect(records(events([line(31, {})]), paths, history)[0]?.app).toBe("demo.first");
});

it("separates reboots, image changes and lookalike messages from authoritative identities", () => {
  const paths = new Map([[path, "installed"]]);
  const rows = records(
    events([
      line(10, { ...identity, senderImagePath: path }),
      line(11, identity),
      line(12, { processImageUUID: "replacement" }),
      line(13, {}),
      line(14, identity),
      line(1, { bootUUID: "next" }),
      line(2, { bootUUID: "next", processID: 18 }),
    ]),
    paths,
    historyOwners(),
  );
  expect(rows.map((row) => row.app)).toEqual([
    undefined,
    "demo.first",
    undefined,
    undefined,
    "demo.first",
    undefined,
    undefined,
  ]);
  const live = records(events([line(20, {})]), paths, undefined);
  expect(live).toMatchObject([{ app: "installed", timestamp: "2026-01-02T17:02:03.004211Z" }]);
});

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

it("distinguishes missing and empty system fields", () => {
  const [missing, empty] = events([
    line(1, {}),
    line(2, { category: "", subsystem: "", senderImagePath: "" }),
  ]);
  expect(missing?.record).not.toHaveProperty("category");
  expect(missing?.record).not.toHaveProperty("tag");
  expect(missing?.record).not.toHaveProperty("subsystem");
  expect(empty?.record).toMatchObject({ category: "", tag: "", subsystem: "" });
  expect(empty?.record).not.toHaveProperty("library");
});
