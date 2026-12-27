import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { type SuiteId, suites } from "../e2e/suites.ts";

export const suiteIds = Object.entries(suites).flatMap(([app, files]) =>
  Object.keys(files).map((file) => `${app}/${file}` as SuiteId),
);

const byFile = new Map(suiteIds.map((id) => [`e2e/${id}.e2e.ts`, id]));
const under = (app: string) => suiteIds.filter((id) => id.startsWith(`${app}/`));
const android = under("android"),
  ios = under("ios"),
  flutter = under("flutter");
const logs: SuiteId[] = ["android/logs", "ios/logs", "flutter/logs"];
const evalSuites: SuiteId[] = ["android/eval", "ios/eval", "flutter/eval"];

// Unlike a platform flag, a shared fixture can have consumers in different hosts.
// Include non-import dependencies (scripts, templates and compiler inputs) explicitly.
const consumers: Record<string, SuiteId[]> = {
  "e2e/input.ts": ["android/input", "ios/lifecycle"],
  "e2e/shared/logs.ts": logs,
  "e2e/shared/eval.ts": evalSuites,
  "e2e/shared/nodes.ts": [...android, ...flutter],
  "e2e/shared/scenarios.ts": ["android/catalog", "ios/catalog", "ios/swiftui-tap", ...flutter],
  "e2e/android/build-locate.ts": ["android/locate", "android/locate-apk"],
  "e2e/ios/tap.ts": ["ios/input", "ios/reconnect", "ios/multi"],
  "e2e/ios/dual.ts": ["ios/multi", "ios/isolation", "ios/input", "ios/reconnect"],
  "e2e/ios/wire.ts": ["ios/mixed", "ios/lifecycle"],
  "e2e/ios/interactions.ts": ["ios/catalog", "ios/swiftui-tap"],
  "e2e/ios/catalog.ts": ["ios/catalog"],
  "e2e/ios/PathCheck.swift": ["ios/catalog"],
  "e2e/flutter/pixels.ts": ["flutter/catalog"],
  "e2e/flutter/rpc.ts": ["flutter/catalog", "flutter/locate"],
  "e2e/flutter/release.ts": ["flutter/release"],
};

const input: SuiteId[] = [
  "android/input",
  "android/touch",
  "ios/package",
  "ios/input",
  "ios/reconnect",
  "ios/swiftui-tap",
  "ios/swipe",
  "ios/occlusion",
  "ios/identity",
  "flutter/input",
  "flutter/run-input",
];
const session: SuiteId[] = [
  "android/forwards",
  "android/snapshot",
  "ios/session",
  "ios/heartbeat",
  "ios/lifecycle",
  "ios/isolation",
  "ios/multi",
  "flutter/catalog",
];

export function isDocumentation(path: string) {
  return /^((AGENTS|GLOSSARY|README|README\.zh-CN)\.md|docs\/.+\.md|(sdk\/(android|ios|flutter)|e2e(\/[^/]+)*)\/README\.md)$/.test(
    path,
  );
}

function targets(path: string): SuiteId[] | "full" {
  const suite = byFile.get(path);
  if (suite) return [suite];
  if (path.endsWith(".e2e.ts")) return "full";
  if (Object.hasOwn(consumers, path)) return consumers[path] ?? [];
  if (isDocumentation(path)) return [];
  if (path.startsWith("scripts/ci-") || path.startsWith("protocol/")) return "full";
  if (
    path.endsWith(".test.ts") ||
    /^(sdk\/ios\/Tests|sdk\/flutter\/[^/]+\/test|packages\/cli\/skill|\.agents\/skills\/mobileuse)\//.test(
      path,
    )
  )
    return [];
  if (/^e2e\/(review\.ts|review\.template\.html|check-review\.mjs)$/.test(path)) return [];
  if (path.startsWith("e2e/android/")) return android;
  if (path.startsWith("e2e/ios/")) return ios;
  if (path.startsWith("e2e/flutter/")) return flutter;
  if (path.startsWith("e2e/compose/")) return ["android/touch"];
  if (path === "scripts/test-indigo.sh") return [];
  if (/^scripts\/npm-/.test(path)) return ["ios/package"];
  if (path.startsWith("demos/ios/")) {
    if (path.endsWith("/IdentitySample.swift")) return ["ios/identity"];
    if (path.endsWith("/Console.swift")) return ["ios/logs"];
    if (path.endsWith("/Geometry.swift"))
      return ["ios/geometry", "ios/package", "ios/input", "ios/reconnect", "ios/multi"];
    return ios;
  }
  if (path.startsWith("demos/android/src/logs/")) return ["android/logs"];
  if (path.startsWith("demos/android/")) return [...android, "ios/isolation"];
  if (
    /^(demos\/flutter|sdk\/flutter)\//.test(path) ||
    path.startsWith("sdk/android/mobileuse-flutter/")
  )
    return flutter;
  if (
    path.startsWith("sdk/android/xml-locate-plugin/") ||
    /\/Xml(LocationLookup|SourceTag)\.kt$/.test(path)
  )
    return ["android/locate-apk", "android/locate"];
  if (path.startsWith("sdk/android/mobileuse-compose/"))
    return [
      "android/touch",
      "android/snapshot",
      "android/locate",
      "android/eval",
      "android/catalog",
    ];
  if (path.startsWith("sdk/android/")) return [...android, ...flutter];
  if (/^sdk\/ios\/locate\/|\/SourceLocation\.swift$/.test(path)) return ["ios/locate"];
  if (path.startsWith("sdk/ios/") || path === "Package.swift" || path === "MobileUse.podspec")
    return [...ios, ...flutter];
  if (/^packages\/(cli|mobileuse-daemon)\//.test(path)) {
    const file = path.replace(/^packages\/[^/]+\/(src\/)?/, "");
    if (/^logs\/android/.test(file)) return ["android/logs", "flutter/logs"];
    if (/^logs\/ios/.test(file)) return ["ios/logs", "flutter/logs"];
    if (file === "native/console.c") return ["ios/logs", "flutter/logs", "ios/package"];
    if (/^(logs\/|(commands|definitions)\/logs\.|log-pipe)/.test(file)) return logs;
    if (/^(eval\/|(commands|definitions)\/eval\.)/.test(file)) return evalSuites;
    if (/^(input\/|(commands|definitions)\/(input|gestures)\.|native\/)/.test(file)) return input;
    if (/^(code-mode\/|(commands|definitions)\/run\.)/.test(file))
      return [
        "android/run",
        "android/run-snapshot",
        "ios/lifecycle",
        "flutter/run-input",
        ...logs,
        ...evalSuites,
      ];
    if (/^(session\/|discovery\/|lock-manager\.|server\.)/.test(file))
      return [...session, ...evalSuites, ...logs];
    if (/^(snapshot\/ios-symbols|commands\/locate)\./.test(file))
      return ["ios/locate", "android/locate", "flutter/locate"];
    if (/^tree\/tree-(text|compression|units)\.ts$/.test(file)) return [];
  }
  return "full";
}

export function planE2E(paths: string[]) {
  const causes = new Map<SuiteId, string[]>();
  let full = !paths.length;
  for (const path of new Set(paths)) {
    const ids = targets(path);
    if (ids === "full") {
      full = true;
      continue;
    }
    for (const id of ids) {
      const reasons = causes.get(id) ?? [];
      reasons.push(path);
      causes.set(id, reasons);
    }
  }
  return {
    full,
    affected: [...causes]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, paths]) => ({ id, paths })),
  };
}

export function comparison(paths: string[], current: { android: boolean; simulators: boolean }) {
  const plan = planE2E(paths);
  const active = [
    ...(current.android ? ["android/locate-apk"] : []),
    ...(current.simulators
      ? [
          "ios/package",
          "ios/input",
          "ios/reconnect",
          "ios/locate",
          "ios/identity",
          "ios/swiftui-tap (compact input diff)",
        ]
      : []),
  ];
  const proposed = [...(plan.full ? ["Full CI"] : []), ...plan.affected.map((entry) => entry.id)];
  return [
    "",
    "#### E2E selection preview",
    "",
    `- Current: ${active.join(", ") || "none"}`,
    `- Proposed (report only): ${proposed.join(", ") || "none"}`,
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log(JSON.stringify(planE2E(process.argv.slice(2)), null, 2));
}
