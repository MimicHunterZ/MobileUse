import assert from "node:assert/strict";
import type { Demo, Platform } from "../e2e/shared/scenarios.ts";
import type { Batch } from "../e2e/shared/selection.ts";
import { type SuiteId, suitePlan } from "../e2e/suites.ts";
import {
  isAndroidSemantics,
  isCodeMode,
  isDartEvalImplementation,
  isGenerator,
  nativeSide,
  planE2E,
  suiteIds,
} from "./ci-e2e.ts";

export const runtimes = {
  "18-5": "iPhone 16 Pro",
  "26-0": "iPhone 17 Pro",
} as const;

type Runtime = keyof typeof runtimes;
type Host = "ios" | "flutter-android";

export interface DeviceJob {
  id: string;
  runtime: Runtime | "api-35" | "offline";
  batches: Batch[];
  instrumentation: boolean;
}

export interface DevicePlan {
  full: boolean;
  release: boolean;
  jobs: DeviceJob[];
  manual: { id: SuiteId; host: Host; reason: string }[];
}

const compact = "compact input diff and JSON share the last observed baseline";
const scriptTests: Partial<Record<SuiteId, string[]>> = {
  "android/eval": ["mobileuse run reports a Kotlin write still in flight when its worker exits"],
  "ios/eval": [
    "mobileuse run binds Swift files to CLI references and reuses a script's object handle",
  ],
  "flutter/eval": [
    "mobileuse run records Dart writes and caught compile errors before an uncaught failure",
  ],
  "ios/lifecycle": ["script rejects BACK and submits edited text with DELETE and ENTER"],
  "ios/logs": [
    "identifies a terminated no-SDK host and preserves its category and sender",
    "preserves the console of a competing launch during readiness",
  ],
};
const baseline = ["package", "input", "reconnect", "locate", "identity"];
const groups: Record<string, string> = {
  package: "input",
  input: "input",
  reconnect: "input",
  locate: "locate",
  identity: "locate",
  eval: "eval",
  logs: "logs",
  startup: "startup",
};
const dual = new Set([...baseline, "occlusion", "swipe", "geometry", "startup"]);
const flutterSides: Platform[] = ["android", "ios"];

function batch(app: Demo, platform: Platform, suites: string[], only?: string[]): Batch {
  suitePlan(app, platform, suites);
  return { app, platform, suites, ...(only && { only }) };
}

export function devicePlan(paths: string[], release = false): DevicePlan {
  const { full: fallback, affected } = planE2E(
    release ? suiteIds.map((id) => `e2e/${id}.e2e.ts`) : paths,
  );
  const full = release || fallback;
  const jobs: DeviceJob[] = [];
  const manual: DevicePlan["manual"] = [];
  const ios = new Set<string>();
  const native = new Set<string>();
  const flutter = new Set<string>();
  const both = new Set(dual);
  let apk = full || paths.some(isGenerator);
  let flutterApk = false;
  const instrumentation =
    full ||
    paths.some(
      (path) =>
        !isAndroidSemantics(path) &&
        /^(demos\/android\/(?!src\/logs\/)|sdk\/android\/(mobileuse-(core|sdk|compose|transport|protocol)\/(src\/(main|androidTest)\/|build\.gradle\.kts$)|settings\.gradle))/.test(
          path,
        ),
    );
  if (fallback) {
    for (const suite of baseline) ios.add(suite);
    native.add("run");
    flutter.add("run-input");
    ios.add("session");
  }

  // A direct edit or another consumer that needs the whole suite wins.
  const subsets = new Map<string, string[]>();
  for (const { id, paths: reasons } of affected) {
    const scripts = scriptTests[id];
    if (!full && scripts && reasons.every(isCodeMode)) subsets.set(id, scripts);
    if (!full && id === "flutter/input" && reasons.every(isDartEvalImplementation))
      subsets.set(id, ["dual 双引擎坐标", "remount 重新挂载视图"]);
    if (
      id === "android/catalog" &&
      instrumentation &&
      reasons.every((path) => /^sdk\/android\/mobileuse-(compose|sdk)\/src\/main\//.test(path))
    ) {
      // CatalogSnapshotTest checks every initial marker. Keep CLI evidence for
      // nested toolkits and both interactive modal scenes.
      subsets.set(id, [
        "interop/round-trip",
        "interop/nested-hosts",
        "windows/native-dialog",
        "windows/compose-modal",
      ]);
    }
    if (id === "ios/catalog" && reasons.every((path) => path === "e2e/ios/PathCheck.swift"))
      subsets.set(id, ["shapes"]);

    const [app, name] = id.split("/") as [Demo, string];
    if (id === "android/locate-apk") apk = true;
    else if (id === "flutter/release")
      flutterApk ||= reasons.some((path) => nativeSide(path) !== "ios");
    else if (app === "android") native.add(name);
    else if (app === "ios") {
      const plan = suitePlan("ios", "ios", [name]);
      if (plan.requiresPair) {
        manual.push({
          id,
          host: "ios",
          reason: plan.isolation ? "two iPhones and Android" : "two iPhones",
        });
      } else {
        ios.add(name);
        if (release || reasons.some((path) => /SwiftUI|\/indigo\.m$|\/orientation\.c$/.test(path)))
          both.add(name);
      }
    } else {
      for (const side of flutterSides) {
        if (!reasons.some((path) => !nativeSide(path) || nativeSide(path) === side)) continue;
        if (side === "android")
          manual.push({ id, host: "flutter-android", reason: "ARM64 Android" });
        else flutter.add(name);
      }
    }
  }

  function batchesFor(app: Demo, platform: Platform, names: string[]) {
    const complete: string[] = [];
    const batches: Batch[] = [];
    for (const name of names) {
      const only = subsets.get(`${app}/${name}`);
      if (only) batches.push(batch(app, platform, [name], only));
      else complete.push(name);
    }
    if (complete.length) batches.unshift(batch(app, platform, complete));
    return batches;
  }

  function push(id: string, runtime: DeviceJob["runtime"], batches: Batch[], testSdk = false) {
    if (batches.length || testSdk) jobs.push({ id, runtime, batches, instrumentation: testSdk });
  }
  if (apk) push("android-apk", "offline", [batch("android", "android", ["locate-apk"])]);
  push(
    "android-device",
    "api-35",
    batchesFor("android", "android", [...native].sort()),
    instrumentation,
  );
  if (flutterApk) push("flutter-apk", "offline", [batch("flutter", "android", ["release"])]);
  for (const runtime of Object.keys(runtimes) as Runtime[]) {
    const buckets = new Map<string, string[]>();
    function add(group: string, suite: string) {
      const list = buckets.get(group) ?? [];
      list.push(suite);
      buckets.set(group, list);
    }
    for (const suite of [...ios].sort()) {
      if (runtime !== "26-0" && !both.has(suite)) continue;
      add(subsets.has(`ios/${suite}`) ? "native" : (groups[suite] ?? "native"), suite);
    }
    // Reuse the locate runner for the session smoke instead of queuing a
    // sixth simulator behind the five already occupied Mac slots.
    const nativeSuites = buckets.get("native");
    if (buckets.has("locate") && nativeSuites?.length === 1 && nativeSuites[0] === "session") {
      add("locate", "session");
      buckets.delete("native");
    }
    // A full Swift Eval already spans the shorter checks. Share one boot
    // without putting the release tarball or another debugger on that path.
    const locate = buckets.get("locate");
    if (locate && ios.has("eval") && !subsets.has("ios/eval")) {
      const candidate = ["logs", "startup", "native"].find((key) => buckets.has(key));
      const extra = candidate && buckets.get(candidate);
      if (
        candidate &&
        extra &&
        (candidate !== "native" ||
          (runtime === "18-5" &&
            extra.every((name) => ["geometry", "occlusion", "swipe"].includes(name))))
      ) {
        locate.push(...extra);
        buckets.delete(candidate);
      }
    }
    for (const [group, names] of buckets) {
      const regular = names.filter((n) => n !== "reconnect");
      const batches = batchesFor("ios", "ios", regular);
      if (fallback && runtime === "26-0" && group === "input" && !ios.has("swiftui-tap"))
        batches.push(batch("ios", "ios", ["swiftui-tap"], [compact]));
      // Reboot runs last and never shares the Vitest process with other suites.
      if (names.includes("reconnect")) batches.push(batch("ios", "ios", ["reconnect"]));
      push(`ios-${runtime}-${group}`, runtime, batches);
    }
  }
  if (flutter.size)
    push("flutter-ios-26-0", "26-0", batchesFor("flutter", "ios", [...flutter].sort()));
  if (fallback) {
    for (const [id, host, reason] of [
      ["flutter/run-input", "flutter-android", "ARM64 Android"],
      ["ios/multi", "ios", "two iPhones"],
      ["ios/isolation", "ios", "two iPhones and Android"],
    ] as const)
      if (!manual.some((item) => item.id === id && item.host === host))
        manual.push({ id, host, reason });
  }
  assert.equal(new Set(jobs.map((job) => job.id)).size, jobs.length);
  return { full, release, jobs, manual };
}

export function macMatrix(plan: DevicePlan) {
  const matrix = plan.jobs.flatMap(({ id, runtime, batches }) => {
    if (runtime === "offline" || runtime === "api-35") return [];
    const suites = batches.flatMap((batch) => batch.suites);
    return [
      {
        id,
        runtime,
        device: runtimes[runtime],
        flutter: batches.some((batch) => batch.app === "flutter"),
        lldb: batches.some(
          (batch) =>
            batch.suites.includes("eval") ||
            (batch.app === "flutter" && batch.suites.includes("logs")),
        ),
        tarball: suites.includes("package"),
        pixels: suites.some((name) => ["catalog", "geometry", "layout"].includes(name)),
      },
    ];
  });
  // Submit debugger jobs first. The runner pool still controls start order.
  return matrix.sort((a, b) => Number(b.lldb) - Number(a.lldb));
}
