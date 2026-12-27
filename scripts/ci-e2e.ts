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
  "e2e/android/demo.ts": android.filter(
    (id) => !["android/locate-apk", "android/logs"].includes(id),
  ),
  "e2e/android/device.ts": android.filter((id) => id !== "android/locate-apk"),
  "e2e/android/build-locate.ts": ["android/locate", "android/locate-apk"],
  "e2e/ios/tap.ts": ["ios/input", "ios/reconnect", "ios/multi"],
  "e2e/ios/dual.ts": ["ios/multi", "ios/isolation", "ios/input", "ios/reconnect"],
  "e2e/ios/wire.ts": ["ios/mixed", "ios/lifecycle"],
  "e2e/ios/interactions.ts": ["ios/catalog", "ios/swiftui-tap"],
  "e2e/ios/catalog.ts": ["ios/catalog"],
  "e2e/ios/PathCheck.swift": ["ios/catalog"],
  "e2e/flutter/fixture.ts": flutter.filter((id) => id !== "flutter/release"),
  "e2e/flutter/wait.ts": flutter.filter((id) => id !== "flutter/release"),
  "e2e/flutter/pixels.ts": ["flutter/catalog"],
  "e2e/flutter/rpc.ts": ["flutter/catalog", "flutter/locate"],
  "e2e/flutter/release.ts": ["flutter/release"],
  "demos/android/src/androidTest/assets/catalog.json": ["android/catalog"],
  "demos/android/scenarios.json": [
    "android/catalog",
    "android/input",
    "android/snapshot",
    "android/run",
    "android/run-snapshot",
    "android/eval",
    "android/locate",
    "android/touch",
  ],
  "demos/ios/scenarios.json": ["ios/catalog", "ios/swiftui-tap"],
  "demos/flutter/scenarios.json": [
    "flutter/catalog",
    "flutter/input",
    "flutter/run-input",
    "flutter/locate",
    "flutter/eval",
    "flutter/logs",
  ],
};

const input: SuiteId[] = [
  "android/input",
  "android/touch",
  "android/run",
  "ios/package",
  "ios/input",
  "ios/reconnect",
  "ios/swiftui-tap",
  "ios/swipe",
  "ios/occlusion",
  "ios/identity",
  "ios/lifecycle",
  "ios/multi",
  "flutter/input",
  "flutter/run-input",
];
const tree: SuiteId[] = [
  "android/snapshot",
  "android/run",
  "android/run-snapshot",
  "ios/session",
  "ios/mixed",
  "ios/swiftui-tap",
  "flutter/catalog",
  "flutter/locate",
];
const session: SuiteId[] = [
  "android/forwards",
  "android/snapshot",
  "ios/session",
  "ios/heartbeat",
  "ios/lifecycle",
  "ios/isolation",
  "ios/reconnect",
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
  if (
    /^(scripts\/ci-|protocol\/|packages\/protocol\/|packages\/rpc\/src\/(?!.*\.test\.ts$))/.test(
      path,
    )
  )
    return "full";
  if (
    /^(packages|scripts|e2e)\/.*\.test\.ts$/.test(path) ||
    /^packages\/[^/]+\/test\//.test(path) ||
    /^sdk\/android\/[^/]+\/src\/(androidTest|test)\//.test(path) ||
    /^demos\/android\/src\/androidTest\//.test(path) ||
    /^(sdk\/ios\/locate\/prepare_test|scripts\/release_test|e2e\/distribution\/evidence_test)\.py$/.test(
      path,
    ) ||
    /^packages\/mobileuse-daemon\/native\/.+\.test\.m$/.test(path) ||
    /^(sdk\/ios\/Tests|sdk\/flutter\/[^/]+\/test|packages\/cli\/skill|\.agents\/skills\/mobileuse)\//.test(
      path,
    )
  )
    return [];
  if (/^e2e\/(review\.ts|review\.template\.html|check-review\.mjs)$/.test(path)) return [];
  if (path.startsWith("e2e/android/fixtures/locate/"))
    return ["android/locate-apk", "android/locate"];
  if (path.startsWith("e2e/android/")) return android;
  if (path.startsWith("e2e/ios/")) return ios;
  if (path.startsWith("e2e/flutter/")) return flutter;
  if (path.startsWith("e2e/compose/")) return ["android/touch"];
  if (path === "scripts/test-indigo.sh") return [];
  if (
    /^(e2e\/android-performance(\.test)?\.mjs|sdk\/android\/(central\/|maven-test\/|check-maven\.py))/.test(
      path,
    )
  )
    return [];
  if (/^scripts\/npm-/.test(path)) return ["ios/package"];
  if (path.startsWith("demos/ios/")) {
    if (path.endsWith("/Controls.swift")) return ["ios/controls", "ios/catalog"];
    if (path.endsWith("/Lifecycle.swift")) return ["ios/lifecycle"];
    if (path.endsWith("/Locate.swift") || path.includes("/Locate/")) return ["ios/locate"];
    if (path.endsWith("/Mixed.swift")) return ["ios/mixed", "ios/eval"];
    if (path.endsWith("/Occlusion.swift")) return ["ios/occlusion", "ios/geometry"];
    if (path.endsWith("/Pages.swift")) return ["ios/pages"];
    if (path.endsWith("/Review.swift")) return ["ios/catalog"];
    if (path.endsWith("/StartupCheck.swift")) return ["ios/startup"];
    if (path.endsWith("/SwiftUILayout.swift") || path.endsWith("/SwiftUISample.swift"))
      return [
        "ios/layout",
        "ios/locate",
        "ios/session",
        "ios/identity",
        "ios/catalog",
        "ios/swiftui-tap",
        "ios/eval",
      ];
    if (path.endsWith("/Interactions.swift"))
      return [
        "ios/catalog",
        "ios/swiftui-tap",
        "ios/package",
        "ios/input",
        "ios/reconnect",
        "ios/multi",
        "ios/swipe",
      ];
    if (path.endsWith("/IdentitySample.swift")) return ["ios/identity"];
    if (path.endsWith("/Console.swift")) return ["ios/logs"];
    if (path.endsWith("/Geometry.swift"))
      return ["ios/geometry", "ios/package", "ios/input", "ios/reconnect", "ios/multi"];
    return ios;
  }
  if (path.startsWith("demos/android/src/logs/")) return ["android/logs"];
  if (path.startsWith("demos/android/"))
    return [...android.filter((id) => id !== "android/locate-apk"), "ios/isolation"];
  if (path.endsWith("/widget_sources.dart"))
    return ["flutter/locate", "flutter/catalog", "flutter/input"];
  if (path.endsWith("/eval_bridge.dart") || /^demos\/flutter\/eval_/.test(path))
    return ["flutter/eval", "flutter/logs"];
  if (path.startsWith("sdk/flutter/ui_packages_test/")) return [];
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
  if (/^sdk\/ios\/locate\/|\/SourceLocation\.swift$/.test(path))
    return ["ios/locate", "ios/identity"];
  if (/^sdk\/ios\/Sources\/MobileUseUIKit\/SwiftUI/.test(path))
    return [
      "ios/identity",
      "ios/locate",
      "ios/mixed",
      "ios/layout",
      "ios/catalog",
      "ios/session",
      "ios/swiftui-tap",
      "flutter/catalog",
    ];
  if (/^sdk\/ios\/Sources\/MobileUseUIKit\/(Occlusion|UIKitControl)\.swift$/.test(path))
    return [
      "ios/occlusion",
      "ios/controls",
      "ios/geometry",
      "ios/input",
      "ios/swiftui-tap",
      "ios/catalog",
      "flutter/input",
      "flutter/catalog",
    ];
  if (/^sdk\/ios\/Sources\/.*\/(MobileUseEvalBridge|EvalEncoder)\.swift$/.test(path))
    return ["ios/eval", "flutter/eval", "flutter/logs"];
  if (path.startsWith("sdk/ios/") || path === "Package.swift" || path === "MobileUse.podspec")
    return [...ios, ...flutter];
  if (/^packages\/(cli|mobileuse-daemon)\//.test(path)) {
    const file = path.replace(/^packages\/[^/]+\/(src\/)?/, "");
    if (/^logs\/android/.test(file)) return ["android/logs", "flutter/logs"];
    if (/^logs\/ios/.test(file)) return ["ios/logs", "flutter/logs"];
    if (file === "native/console.c") return ["ios/logs", "flutter/logs", "ios/package"];
    if (/^(logs\/|(commands|definitions)\/logs\.|log-pipe)/.test(file)) return logs;
    if (/^eval\/(android|kotlin|toolchain)\./.test(file))
      return ["android/eval", "flutter/eval", "flutter/logs"];
    if (/^eval\/(ios|swift|lldb-dap)\./.test(file))
      return ["ios/eval", "flutter/eval", "flutter/logs"];
    if (/^eval\/(dart|flutter)/.test(file)) return ["flutter/eval", "flutter/input"];
    if (/^(eval\/|(commands|definitions)\/eval\.)/.test(file)) return evalSuites;
    if (/^discovery\/adb-/.test(file))
      return [
        "android/forwards",
        "android/snapshot",
        "android/logs",
        "flutter/catalog",
        "flutter/logs",
      ];
    if (/^discovery\/simctl-/.test(file))
      return [
        "ios/session",
        "ios/lifecycle",
        "ios/multi",
        "ios/isolation",
        "ios/reconnect",
        "ios/logs",
        "flutter/catalog",
      ];
    if (/^(input\/adb-|native\/(MobileUseDrag|build-drag))/.test(file))
      return [...input.filter((id) => !id.startsWith("ios/")), "ios/package"];
    if (/^(input\/simulator-|native\/(indigo|orientation))/.test(file))
      return input.filter((id) => !id.startsWith("android/"));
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
    if (/^(tree\/|snapshot\/|(commands|definitions)\/(tree|find)\.)/.test(file)) return tree;
  }
  return "full";
}

// Flutter is one suite directory but the native integrations are separate consumers.
export function nativeSide(path: string) {
  if (
    /^(sdk\/android\/|sdk\/flutter\/mobileuse_flutter\/android\/|demos\/flutter\/(build\.sh|MainActivity\.kt)|packages\/mobileuse-daemon\/(src\/(logs\/android|input\/adb-|discovery\/adb-|eval\/(kotlin|android|toolchain))|native\/(MobileUseDrag|build-drag)))/.test(
      path,
    )
  )
    return "android";
  if (
    /^(sdk\/ios\/|sdk\/flutter\/mobileuse_flutter\/ios\/|Package\.swift$|MobileUse\.podspec$|demos\/flutter\/(build-ios\.sh|.*\.swift$)|e2e\/flutter\/ios-project\.ts|packages\/mobileuse-daemon\/(src\/(logs\/ios|input\/simulator-|discovery\/simctl-|eval\/(ios|swift|lldb-dap)|snapshot\/ios-symbols)|native\/(console|indigo|orientation)))/.test(
      path,
    )
  )
    return "ios";
  return undefined;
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
    "#### E2E selection",
    "",
    `- Previous scope: ${active.join(", ") || "none"}`,
    `- Impacted suites: ${proposed.join(", ") || "none"}`,
    "",
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log(JSON.stringify(planE2E(process.argv.slice(2)), null, 2));
}
