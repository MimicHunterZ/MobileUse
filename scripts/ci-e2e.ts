import { realpathSync } from "node:fs";
import { join } from "node:path";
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
const iosWithSession = ios.filter((id) => id !== "ios/startup" && id !== "ios/logs");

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
  "e2e/ios/fixture.ts": iosWithSession.filter((id) => id !== "ios/eval"),
  "e2e/ios/nodes.ts": iosWithSession,
  "e2e/ios/gesture-points.ts": ["ios/catalog", "ios/swiftui-tap"],
  "e2e/ios/layout-frame.ts": ["ios/layout"],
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
  "android/input",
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

export function isCodeMode(path: string) {
  return path.startsWith("packages/cli/src/code-mode/");
}

export function isDartEvalImplementation(path: string) {
  return /^packages\/mobileuse-daemon\/src\/eval\/(dart|flutter(-(bridge|frontend|kernel|toolchain|vm))?)\.ts$/.test(
    path,
  );
}

export function isCliEntry(path: string) {
  return /^packages\/(cli\/src\/(bin|index|execute|call-daemon|definitions\/(commands|environment|options|runtime|targets|types|envelope))|mobileuse-daemon\/src\/index)\.ts$/.test(
    path,
  );
}

export function isGenerator(path: string) {
  return path.startsWith("protocol/codegen/") && !path.endsWith(".test.ts");
}

export function isSnapshotAssertion(path: string) {
  return /^e2e\/ios\/(gestures|swiftui|layout)\.ts$/.test(path);
}

// The SwiftPM demo uses the SDK sources directly. native.test.ts checks the
// CocoaPods links, including missing, absolute and misdirected links.
function isNativeSourceLink(path: string) {
  const prefix = "sdk/flutter/mobileuse_flutter/ios/Native/";
  if (!path.startsWith(prefix) || !/\.(swift|h|m)$/.test(path)) return false;
  const source = join(import.meta.dirname, "../sdk/ios/Sources", path.slice(prefix.length));
  try {
    return realpathSync(join(import.meta.dirname, "..", path)) === source;
  } catch {
    return false;
  }
}

export function isDocumentation(path: string) {
  return /^((AGENTS|GLOSSARY|README|README\.zh-CN)\.md|docs\/.+\.md|(sdk\/(android|ios|flutter)|e2e(\/[^/]+)*)\/README\.md)$/.test(
    path,
  );
}

export function isAndroidTouchHelper(path: string) {
  return /^packages\/mobileuse-daemon\/native\/(MobileUse(?:Drag|Gesture|Touch)|build-drag)/.test(
    path,
  );
}

// Keep the instrumentation and CLI selectors in sync. Only these rules
// operate on JVM-readable properties, without live layout or provider access.
export function isAndroidSemantics(path: string) {
  return (
    path ===
      "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewSemantics.kt" ||
    path ===
      "sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeSemantics.kt"
  );
}

export function isGesturePlanning(path: string) {
  return /^packages\/mobileuse-daemon\/src\/input\/(input-gesture|tap-point|swipe|tracks)\.ts$/.test(
    path,
  );
}

function targets(path: string): SuiteId[] | "full" {
  const suite = byFile.get(path);
  if (suite) return [suite];
  if (Object.hasOwn(consumers, path)) return consumers[path] ?? [];
  if (path.endsWith(".e2e.ts")) return "full";
  if (isDocumentation(path) || isAndroidSemantics(path) || isSnapshotAssertion(path)) return [];
  // codegen:check compares the generated files. Each changed output selects
  // its own platform below. The schema is also consumed directly at runtime.
  if (
    isGenerator(path) ||
    /^scripts\/ci-(changes|e2e|matrix)\.ts$/.test(path) ||
    path.startsWith("scripts/protocol-compile-probes/") ||
    /^(packages|scripts|protocol|e2e)\/.*\.test\.ts$/.test(path)
  )
    return [];
  if (/^(scripts\/ci-|protocol\/|packages\/protocol\/|packages\/rpc\/src\/)/.test(path))
    return "full";
  if (
    isCliEntry(path) ||
    /^packages\/cli\/src\/(argv|help|exit-codes|output|skill|commands\/(eval|find|input|run)|definitions\/(eval|gestures|input|logs|run|tree))\.ts$/.test(
      path,
    ) ||
    /^packages\/cli\/native\/(build-log-pipe\.sh|log-pipe\.c)$/.test(path) ||
    /^scripts\/skills\//.test(path) ||
    /^packages\/[^/]+\/test\//.test(path) ||
    /^sdk\/android\/[^/]+\/src\/(androidTest|test)\//.test(path) ||
    /^demos\/android\/src\/androidTest\//.test(path) ||
    path.startsWith("sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Tests/") ||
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
  if (path === "scripts/npm-check.ts") return [];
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
  if (path === "sdk/flutter/mobileuse_flutter/lib/src/control_semantics.dart") return [];
  if (path === "sdk/flutter/mobileuse_flutter/lib/src/widget_sources.dart")
    return ["flutter/locate", "flutter/catalog", "flutter/input"];
  if (
    path === "sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart" ||
    path ===
      "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterEvalBridge.swift" ||
    /^demos\/flutter\/eval_/.test(path)
  )
    return ["flutter/eval", "flutter/logs"];
  if (path.startsWith("sdk/flutter/ui_packages_test/") || isNativeSourceLink(path)) return [];
  if (
    path === "demos/flutter/main.dart" ||
    path === "sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart"
  )
    return [
      "flutter/input",
      "flutter/catalog",
      "flutter/locate",
      "flutter/run-input",
      "flutter/eval",
      "flutter/logs",
    ];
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
  if (/^sdk\/android\/.*\/(EvalEncoder|EvalModule)\.kt$/.test(path))
    return ["android/eval", "flutter/eval", "flutter/logs"];
  if (
    /^sdk\/android\/.*\/(ViewProvider|PageCollector|UiModule|A11ySupport|WindowRoots)\.kt$/.test(
      path,
    )
  )
    return [
      "android/catalog",
      "android/touch",
      "android/snapshot",
      "android/locate",
      "android/input",
      "flutter/catalog",
      "flutter/input",
    ];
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
  // Keep reflection, native casts, bundle access and live bindings on devices.
  if (
    /^sdk\/ios\/Sources\/MobileUseUIKit\/(SwiftUIGestureRules|SwiftUITextFormat|WindowSelection)\.swift$/.test(
      path,
    )
  )
    return [];
  const swiftUI = "sdk/ios/Sources/MobileUseUIKit/SwiftUI";
  if (path.startsWith(swiftUI)) {
    const checks: SuiteId[] = [
      "ios/identity",
      "ios/locate",
      "ios/mixed",
      "ios/layout",
      "ios/catalog",
      "ios/session",
      "ios/swiftui-tap",
    ];
    // Provider selection runs for Flutter views too. These readers only run
    // after SwiftUIProvider has claimed a hosting view.
    if (
      !/^(Runtime|Parser|AttributeGraph|Identity|Text|Interactions|Mounts)\.swift$/.test(
        path.slice(swiftUI.length),
      )
    )
      checks.push("flutter/catalog");
    return checks;
  }
  if (
    /^sdk\/ios\/Sources\/MobileUseUIKit\/(Occlusion|UIKitControl|UIKitRuntime|UIKitSnapshot|AccessibilityElements)\.swift$/.test(
      path,
    )
  )
    return [
      "ios/occlusion",
      "ios/controls",
      "ios/layout",
      "ios/session",
      "ios/mixed",
      "ios/pages",
      "ios/geometry",
      "ios/input",
      "ios/swiftui-tap",
      "ios/catalog",
      "flutter/input",
      "flutter/catalog",
    ];
  if (
    /^sdk\/ios\/Sources\/MobileUseTransport\/(MobileUseEvalBridge|EvalEncoder|SessionObjects)\.swift$/.test(
      path,
    )
  )
    return ["ios/eval", "flutter/eval", "flutter/logs"];
  // Core owns the bootstrap reference, creation stacks, UI and Eval interfaces.
  // The Console host links none of these, and helper restarts exercise the CLI.
  if (path === "sdk/ios/Sources/MobileUseCore/MobileUseCore.swift")
    return [
      "ios/startup",
      "ios/locate",
      "ios/identity",
      "ios/session",
      "ios/mixed",
      "ios/eval",
      "flutter/catalog",
      "flutter/locate",
      "flutter/eval",
    ];
  if (path === "sdk/ios/Sources/MobileUseTransport/TreeResponse.swift")
    return ["ios/session", "ios/mixed", "ios/catalog", "ios/swiftui-tap", "flutter/catalog"];
  if (path === "sdk/ios/Sources/MobileUseTransport/GeneratedTransport.swift")
    return [...iosWithSession, ...flutter];
  if (
    /^sdk\/ios\/Sources\/MobileUseTransport\/(SimulatorServer|SimulatorSession)\.swift$/.test(path)
  )
    return [
      "ios/session",
      "ios/heartbeat",
      "ios/lifecycle",
      "ios/multi",
      "ios/isolation",
      "ios/reconnect",
      "ios/eval",
      "flutter/catalog",
      "flutter/eval",
    ];
  if (
    /^sdk\/ios\/Sources\/MobileUseRuntime\//.test(path) ||
    path === "Package.swift" ||
    path === "MobileUse.podspec"
  )
    return [
      "ios/startup",
      "ios/session",
      "ios/locate",
      "ios/package",
      "ios/mixed",
      "flutter/catalog",
      "flutter/locate",
    ];
  if (path.startsWith("sdk/ios/")) return [...ios, ...flutter];
  if (
    isGesturePlanning(path) ||
    /^packages\/mobileuse-daemon\/src\/(input\/input-display|discovery\/shared-task|logs\/(android-logcat|ios-events)|eval\/(comments|pending|swift-parser|dart-parser|check-snippets))\.ts$/.test(
      path,
    )
  )
    return [];
  if (/^packages\/(cli|mobileuse-daemon)\//.test(path)) {
    const file = path.replace(/^packages\/[^/]+\/(src\/)?/, "");
    if (
      /^(daemon-client|daemon-bin|commands\/(devices|locks|daemon)|snapshot\/ref-space)\.ts$/.test(
        file,
      )
    )
      return session;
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
    if (file.startsWith("input/adb-") || isAndroidTouchHelper(path))
      return input.filter((id) => !id.startsWith("ios/"));
    if (/^(input\/simulator-|native\/(indigo|orientation))/.test(file))
      return input.filter((id) => !id.startsWith("android/"));
    if (/^(input\/|(commands|definitions)\/(input|gestures)\.|native\/)/.test(file)) return input;
    if (isCodeMode(path))
      return [
        "android/run",
        "android/run-snapshot",
        "ios/lifecycle",
        "flutter/run-input",
        "android/logs",
        "ios/logs",
        ...evalSuites,
      ];
    if (/^(session\/|discovery\/|lock-manager\.|server\.)/.test(file))
      return [...session, ...evalSuites, ...logs];
    if (file === "snapshot/ios-symbols.ts") return ["ios/locate"];
    if (
      /^packages\/mobileuse-daemon\/src\/(snapshot\/(find|changes)|tree\/tree-diff)\.ts$/.test(path)
    )
      return [];
    if (file === "commands/locate.ts") return ["ios/locate", "android/locate", "flutter/locate"];
    if (/^tree\/tree-(text|compression|units|groups|actions)\.ts$/.test(file)) return [];
    if (/^(tree\/|snapshot\/|(commands|definitions)\/(tree|find)\.)/.test(file)) return tree;
  }
  return "full";
}

// Flutter is one suite directory but the native integrations are separate consumers.
export function nativeSide(path: string) {
  if (path.startsWith("sdk/android/") || path.startsWith("sdk/flutter/mobileuse_flutter/android/"))
    return "android";
  if (path.startsWith("sdk/ios/") || path.startsWith("sdk/flutter/mobileuse_flutter/ios/"))
    return "ios";
  if (/^demos\/flutter\/(build\.sh|MainActivity\.kt)$/.test(path)) return "android";
  if (
    /^demos\/flutter\/(build-ios\.sh|.*\.swift)$/.test(path) ||
    ["Package.swift", "MobileUse.podspec", "e2e/flutter/ios-project.ts"].includes(path)
  )
    return "ios";
  if (!path.startsWith("packages/mobileuse-daemon/")) return undefined;
  const file = path.slice("packages/mobileuse-daemon/".length);
  if (
    /^src\/(logs\/android|input\/adb-|discovery\/adb-|eval\/(kotlin|android|toolchain))/.test(
      file,
    ) ||
    isAndroidTouchHelper(path)
  )
    return "android";
  if (
    /^src\/(logs\/ios|input\/simulator-|discovery\/simctl-|eval\/(ios|swift|lldb-dap)|snapshot\/ios-symbols)/.test(
      file,
    ) ||
    /^native\/(console|indigo|orientation)/.test(file)
  )
    return "ios";
  return undefined;
}

// Removing both a file and its registry entry must not silently remove a gate.
// A move maps the old path to its successors in consumers. A retired check
// needs an explicit empty mapping with its rationale in the reviewed change.
export function unmappedSuites(paths: string[]) {
  return paths.filter(
    (path) =>
      path.startsWith("e2e/") &&
      path.endsWith(".e2e.ts") &&
      !byFile.has(path) &&
      !Object.hasOwn(consumers, path),
  );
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

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  console.log(JSON.stringify(planE2E(process.argv.slice(2)), null, 2));
}
