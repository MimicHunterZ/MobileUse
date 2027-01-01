import { afterAll, describe, expect, it } from "vitest";
import {
  checkImport,
  checkNative,
  checkSource,
  checkSwiftSingleModuleImports,
} from "./check-layers.ts";
import { createParser } from "./native-parser.ts";

describe("workspace layers", () => {
  const cli = "@mimichunterz/mobileuse";
  const rpc = "packages/rpc/src/connection.ts";
  it.each([
    ["kotlin/transport.ts", ".."],
    ["swift/transport.ts", ".."],
    ["emit-dart.ts", "."],
  ])("keeps %s downstream of the shared generation plan", (entry, shared) => {
    const file = `protocol/codegen/${entry}`;
    for (const source of [
      `import { buildStreamContext, isFieldAlwaysPresent, type StreamContext } from "${shared}/stream.ts"`,
      `import type { ObjectDef } from "${shared}/ir.ts"`,
      `import { buildGenerationPlan } from "${shared}/plan.ts"`,
      `const plan = import("${shared}/plan.ts")`,
    ]) {
      expect(checkSource(file, source)[0]).toContain("buildGenerationPlan");
    }
    expect(checkSource(file, `import type { GenerationPlan } from "${shared}/plan.ts"`)).toEqual(
      [],
    );
    expect(checkSource(file, `import { type FieldType } from "${shared}/plan.ts"`)).toEqual([]);
  });
  it.each(["kotlin", "swift"])("allows %s transport to import its own codec", (lang) => {
    expect(
      checkSource(
        `protocol/codegen/${lang}/transport.ts`,
        'import { emitWireObjectCodec } from "./codec.ts"',
      ),
    ).toEqual([]);
  });
  it.each(["kotlin", "swift", "dart"])("checks nested %s renderer imports", (lang) => {
    const file = `protocol/codegen/${lang}/helpers/fields.ts`;
    const other = lang === "swift" ? "kotlin" : "swift";
    for (const source of [
      'import type { FieldPlan } from "../../plan.ts"',
      'import { render } from "../codec.ts"',
      `import { ${lang}Templates } from "../../templates.ts"`,
    ])
      expect(checkSource(file, source)).toEqual([]);
    for (const source of [
      'import { Type } from "../../../schema/index.ts"',
      'import { buildGenerationPlan } from "../../plan.ts"',
      'export { buildIR } from "../../ir.ts"',
      'export * from "../../templates.ts"',
      'export { kotlinTemplates } from "../../templates.ts"',
      'import * as templates from "../../templates.ts"',
      `import { ${other}Templates as ${lang}Templates } from "../../templates.ts"`,
      `import { render } from "../../${other}/codec.ts"`,
      `import { emit } from "../../emit-${lang}.ts"`,
      'import "./helper.test.ts"',
      'const helper = import("../codec.ts")',
      "const helper = import(name)",
      'const helper = require("../codec.ts")',
      'import helper = require("../codec.ts")',
    ])
      expect(checkSource(file, source), source).toHaveLength(1);
  });
  it("limits the template loader to static filesystem imports", () => {
    const file = "protocol/codegen/templates.ts";
    expect(checkSource(file, 'import { readFileSync } from "node:fs"')).toEqual([]);
    expect(checkSource(file, 'import { buildIR } from "./ir.ts"')).toHaveLength(1);
    expect(checkSource(file, 'export * from "node:fs"')).toHaveLength(1);
    expect(checkSource(file, 'import("node:fs")')).toHaveLength(1);
  });
  it("keeps device submission out of input planning", () => {
    const dir = "packages/mobileuse-daemon/src/input/";
    for (const source of [
      'import type { InputBackend } from "./input-backend.ts"',
      'export { AdbInput } from "../input/adb-input.js"',
      'const indigo = import("./simulator-input.ts")',
      'const adb = require("../discovery/adb-backend")',
      'import { bindDeviceInput } from "./input-dispatch.ts"',
      'import { spawn } from "node:child_process"',
    ]) {
      expect(checkSource(`${dir}input-router.ts`, source)[0]).toContain("Return one InputPlan");
    }
    expect(
      checkSource(`${dir}new-gesture-helper.ts`, 'export { AdbInput } from "./adb-input.ts"')[0],
    ).toContain("Return one InputPlan");
    expect(
      checkSource(`${dir}input-router.ts`, 'import { prepareGesture } from "./input-gesture.ts"'),
    ).toEqual([]);
    expect(
      checkSource(
        `${dir}input-dispatch.ts`,
        'import type { InputBackend } from "./input-backend.ts"',
      ),
    ).toEqual([]);
  });
  it.each(["doubletap.ts", "track-progress.ts"])(
    "keeps %s independent of device submission",
    (name) => {
      const file = `packages/mobileuse-daemon/src/input/${name}`;
      for (const [source, target] of [
        ['import { adbShell } from "./adb-shell.ts"', "adb-shell.ts"],
        ['import { spawn } from "node:child_process"', "node:child_process"],
        ['import { bindDeviceInput } from "./input-dispatch.ts"', "input-dispatch.ts"],
      ] as const) {
        const errors = checkSource(file, source);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain(target);
        expect(errors[0]).toContain("let bindDeviceInput submit it to the platform backend");
      }
      expect(
        checkSource(
          file,
          'import type { ActiveInput } from "./input-execution.ts"; import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc"',
        ),
      ).toEqual([]);
    },
  );
  it("keeps command and daemon implementations independent of their entry points", () => {
    const command = "packages/cli/src/commands/tree.ts";
    const query = "packages/mobileuse-daemon/src/snapshot/snapshot-query.ts";
    expect(checkSource(command, 'import type { CliRunResult } from "../index.ts"')).toHaveLength(1);
    expect(checkSource(command, 'import "../index.js"')).toHaveLength(1);
    expect(checkSource(command, 'import "../bin"')).toHaveLength(1);
    expect(checkSource(command, 'import type { CliRunResult } from "../output.ts"')).toEqual([]);
    expect(checkSource(query, 'import "../session/../server.ts"')).toHaveLength(1);
    expect(checkSource(query, 'import "../server.js"')).toHaveLength(1);
    expect(checkSource(query, 'import "../tree/tree-service.ts"')).toEqual([]);
  });
  it("binds log subscriptions at CLI connection setup, outside generic RPC calls", () => {
    const call = "packages/cli/src/call-daemon.ts";
    for (const source of [
      'import type { LogConsumer } from "./commands/logs/client.ts"',
      'export * from "./commands/logs.js"',
      'const pipe = import("./commands/logs/pipe.ts")',
    ])
      expect(checkSource(call, source), source).toHaveLength(1);
    expect(checkSource(call, `import type { RpcConnection } from "${cli}-rpc"`)).toEqual([]);
    expect(
      checkSource(
        "packages/cli/src/daemon-client.ts",
        'import { bindLogs } from "./commands/logs/client.ts"',
      ),
    ).toEqual([]);
  });
  it("keeps log collection independent of application state and platform input", () => {
    const daemon = "packages/mobileuse-daemon/src";
    const query = `${daemon}/logs/query.ts`;
    for (const source of [
      'import type { Registry } from "../session/registry.ts"',
      'export * from "../snapshot/snapshot-stores.js"',
      'const input = import("../input/app-input.ts")',
      'import { parseRunningApps } from "../discovery/simctl-backend.ts"',
      'const adb = require("../discovery/adb-backend")',
    ])
      expect(checkSource(query, source), source).toHaveLength(1);
    expect(
      checkSource(
        `${daemon}/logs/handler.ts`,
        'import type { LockManager } from "../lock-manager.ts"; import type { DeviceDirectory } from "../discovery/device-directory.ts"',
      ),
    ).toEqual([]);
    expect(
      checkSource(`${daemon}/logs/ios-console.ts`, 'import "../discovery/simulator-processes.ts"'),
    ).toEqual([]);
    expect(checkSource(`${daemon}/server.ts`, 'import "./logs/handler.ts"')).toEqual([]);
  });
  it("publishes devices to the session layer and keeps the process parser independent", () => {
    const daemon = "packages/mobileuse-daemon/src";
    const directory = `${daemon}/discovery/device-directory.ts`;
    const processes = `${daemon}/discovery/simulator-processes.ts`;
    for (const target of [
      "session/app-link",
      "session/registry",
      "snapshot/snapshot-store",
      "logs/handler",
      "input/app-input",
      "eval/execute",
    ])
      expect(checkSource(directory, `import "../${target}.ts"`), target).toHaveLength(1);
    expect(checkSource(processes, 'export * from "./simctl-backend.ts"')).toHaveLength(1);
    expect(checkSource(processes, 'import "../input/simulator-input.ts"')).toHaveLength(1);
    expect(checkSource(directory, 'import { SharedTasks } from "./shared-task.ts"')).toEqual([]);
    expect(
      checkSource(`${daemon}/session/app-link.ts`, 'import "../discovery/device-directory.ts"'),
    ).toEqual([]);
    expect(
      checkSource(`${daemon}/discovery/simctl-backend.ts`, 'import "./simulator-processes.ts"'),
    ).toEqual([]);
  });
  it("keeps offline tree rendering independent of daemon state", () => {
    const tree = "packages/mobileuse-daemon/src/tree/tree-service.ts";
    expect(checkSource(tree, 'import "../session/registry.ts"')).toHaveLength(1);
    expect(checkSource(tree, 'export * from "./tree-text.ts"')).toEqual([]);
  });
  it("checks manifest dependencies as well as source imports", () => {
    expect(checkImport("packages/protocol/package.json", `${cli}-rpc`, 1)).toHaveLength(1);
    expect(checkImport("packages/mobileuse-daemon/package.json", `${cli}-rpc`, 1)).toEqual([]);
  });
  it.each([
    `import type {X} from "${cli}"`,
    `export {X} from "${cli}-daemon"`,
    `export * from "${cli}-protocol/src/index"`,
    `const mod = import("${cli}-daemon")`,
    'import "../../../protocol/schema/index.ts"',
    'import "../../protocol/src/index.ts"',
    `type X=import("${cli}").X`,
    `import.meta.resolve("${cli}-daemon/daemon-bin")`,
  ])("rejects %s", (source) => expect(checkSource(rpc, source)).toHaveLength(1));
  it("allows declared public entries and the protocol schema bridge", () => {
    expect(
      checkSource(
        "packages/cli/src/daemon-client.ts",
        `import.meta.resolve("${cli}-daemon/daemon-bin")`,
      ),
    ).toEqual([]);
    expect(
      checkSource(
        "packages/protocol/src/index.ts",
        'export * from "../../../protocol/schema/index.ts"',
      ),
    ).toEqual([]);
    expect(checkSource(rpc, `import "${cli}-protocol"; // import "${cli}"`)).toEqual([]);
  });
  it("includes actionable fix guidance in layer error messages", () => {
    expect(checkImport("packages/protocol/package.json", `${cli}-rpc`, 1)[0]).toContain(
      "Allowed dependencies for packages/protocol: protocol.",
    );
    expect(checkSource(rpc, `export * from "${cli}-protocol/src/index"`)?.[0]).toContain(
      `Use one of ${cli}-protocol's public exports: .`,
    );
    expect(checkSource(rpc, 'import "../../protocol/src/index.ts"')?.[0]).toContain(
      "workspace package name",
    );
  });
});

describe("native dependencies", async () => {
  const kotlin = await createParser("kotlin");
  const swift = await createParser("swift");
  afterAll(() => {
    kotlin.delete();
    swift.delete();
  });
  const gradle = (source: string) =>
    checkNative(
      kotlin,
      "sdk/android/mobileuse-core/build.gradle.kts",
      `dependencies {\n${source}\n}`,
    );
  const spm = (source: string) => checkNative(swift, "Package.swift", `let targets = [${source}]`);
  it("checks Gradle project paths and excludes tests and comments", () => {
    expect(
      gradle(
        'api(project(":mobileuse-protocol"))\ntestImplementation(project(":mobileuse-sdk")) // project(":x")',
      ),
    ).toEqual([]);
    expect(gradle('implementation(project(path = ":mobileuse-compose"))')).toHaveLength(1);
    expect(gradle("api(project(module))")).toHaveLength(1);
  });
  it("distinguishes Gradle dependency configurations from project metadata and tasks", () => {
    expect(
      gradle(
        'dependsOn(project(":mobileuse-sdk").tasks)\nval sdkVersion = project(":mobileuse-sdk").version',
      ),
    ).toEqual([]);
    expect(gradle('add("debugImplementation", project(":mobileuse-sdk"))')).toHaveLength(1);
    expect(gradle('"implementation"(project(":mobileuse-sdk"))')).toHaveLength(1);
    expect(gradle('androidTestImplementation(project(":mobileuse-sdk"))')).toEqual([]);
  });
  it("enforces mobileuse-transport isolation and forbids api exposure", () => {
    const checkModule = (mod: string, body: string) =>
      checkNative(kotlin, `sdk/android/${mod}/build.gradle.kts`, `dependencies {\n${body}\n}`);
    expect(
      checkModule(
        "mobileuse-transport",
        'implementation(project(":mobileuse-protocol"))\nimplementation(project(":mobileuse-core"))',
      ),
    ).toEqual([]);
    expect(checkModule("mobileuse-transport", 'api(project(":mobileuse-protocol"))')).toHaveLength(
      1,
    );
    expect(
      checkModule(
        "mobileuse-sdk",
        'api(project(":mobileuse-core"))\nimplementation(project(":mobileuse-transport"))',
      ),
    ).toEqual([]);
    expect(checkModule("mobileuse-sdk", 'api(project(":mobileuse-transport"))')).toHaveLength(1);
    expect(
      checkModule("mobileuse-compose", 'implementation(project(":mobileuse-transport"))'),
    ).toHaveLength(1);
    expect(
      checkModule("mobileuse-flutter", 'implementation(project(":mobileuse-transport"))'),
    ).toHaveLength(1);
    expect(
      checkModule("mobileuse-core", 'implementation(project(":mobileuse-transport"))'),
    ).toHaveLength(1);
  });
  it("checks Swift target names, MobileUseTransport isolation, and explicit references", () => {
    expect(
      spm(
        '.target(name: "MobileUseCore", dependencies: ["MobileUseProtocol", "MobileUseRuntime"]), .target(name: "MobileUseTransport", dependencies: ["MobileUseProtocol", "MobileUseCore"]), .target(name: "MobileUse", dependencies: ["MobileUseCore", "MobileUseProtocol", "MobileUseTransport", "MobileUseUIKit"]), .testTarget(name: "Tests", dependencies: ["MobileUse"])',
      ),
    ).toEqual([]);
    expect(
      spm(
        '.target(name: "MobileUseCore", dependencies: [/* ok */ "MobileUseProtocol", .target(name: "MobileUseUIKit")])',
      ),
    ).toHaveLength(1);
    expect(
      spm('.target(name: "MobileUseUIKit", dependencies: ["MobileUseTransport"])'),
    ).toHaveLength(1);
    expect(
      spm('.target(name: "MobileUseCore", dependencies: ["MobileUseTransport"])'),
    ).toHaveLength(1);
    expect(spm('.target(name: "MobileUseProtocol", dependencies: ["MobileUseCore"])')).toHaveLength(
      1,
    );
    expect(spm('.target(name: "MobileUseCore", dependencies: deps)')).toHaveLength(1);
  });
  it("checks Flutter SwiftPM target edges including .product references", () => {
    expect(
      spm(
        '.target(name: "MobileUseFlutterObjC", dependencies: [.product(name: "FlutterFramework", package: "FlutterFramework")]), .target(name: "mobileuse_flutter", dependencies: [.product(name: "FlutterFramework", package: "FlutterFramework"), .product(name: "MobileUse", package: "MobileUse"), .product(name: "MobileUseProtocol", package: "MobileUse"), "MobileUseFlutterObjC"])',
      ),
    ).toEqual([]);
    expect(
      spm(
        '.target(name: "mobileuse_flutter", dependencies: [.product(name: "MobileUseTransport", package: "MobileUse")])',
      ),
    ).toHaveLength(1);
    const forbidden = spm(
      '.target(name: "MobileUseFlutterObjC", dependencies: [.product(name: "MobileUse", package: "MobileUse")])',
    );
    expect(forbidden).toHaveLength(1);
    expect(forbidden[0]).toContain(
      "Allowed dependencies for MobileUseFlutterObjC: FlutterFramework.",
    );
  });
  it("checks both branches of conditional SwiftPM dependencies and rejects unresolved operands", () => {
    const check = (deps: string) =>
      spm(`.target(name: "MobileUseFlutterObjC", dependencies: ${deps})`);
    expect(
      check(
        '[] + (enabled ? [.product(name: "FlutterFramework", package: "FlutterFramework")] : [])',
      ),
    ).toEqual([]);
    for (const deps of [
      'enabled ? ["MobileUse"] : []',
      '[] + (enabled ? [] : ["MobileUse"])',
      '["MobileUse"] + []',
    ])
      expect(check(deps)[0]).toContain("Allowed dependencies for MobileUseFlutterObjC");
    for (const deps of ["[] + other", "enabled ? other : []", "enabled ? [] : other"])
      expect(check(deps)[0]).toContain("unresolved Swift target dependencies");
  });
  it.each([
    'dependencies { debugImplementation(project(":mobileuse-sdk")) }',
    'kotlin.srcDir(src.resolve("kotlin"))',
    'resources.srcDir(src.resolve("resources"))',
    'manifest.srcFile("AndroidManifest.xml")',
    'apply(plugin = "org.jetbrains.kotlin.android")',
    'plugins { id("org.jetbrains.kotlin.android") }',
  ])("keeps SDK builds outside the Flutter Git plugin: %s", (source) => {
    const file = "sdk/flutter/mobileuse_flutter/android/build.gradle.kts";
    expect(checkNative(kotlin, file, source)).toHaveLength(1);
  });

  it.each([
    ["!MOBILEUSE_SINGLE_MODULE && os(iOS) || DEBUG", 1],
    ["DEBUG || os(iOS) && !MOBILEUSE_SINGLE_MODULE", 1],
    ["!(MOBILEUSE_SINGLE_MODULE && os(iOS))", 1],
    ["!MOBILEUSE_SINGLE_MODULE && (os(iOS) || DEBUG)", 0],
    ["(!MOBILEUSE_SINGLE_MODULE && os(iOS)) || (!MOBILEUSE_SINGLE_MODULE && DEBUG)", 0],
    ["!(MOBILEUSE_SINGLE_MODULE || DEBUG)", 0],
  ] as const)("respects Swift conditional precedence in %s", (condition, errors) => {
    expect(
      checkSwiftSingleModuleImports(
        swift,
        "Foo.swift",
        `#if ${condition}
import MobileUse
#endif`,
      ),
    ).toHaveLength(errors);
  });

  it("guards internal MobileUse Swift imports for single-module CocoaPods builds", () => {
    expect(
      checkSwiftSingleModuleImports(
        swift,
        "MobileUseCore.swift",
        `import Foundation
#if DEBUG && !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#if os(iOS)
import MobileUseRuntime
#else
import MobileUseCore
#endif
#endif`,
      ),
    ).toEqual([]);

    const unguarded = checkSwiftSingleModuleImports(
      swift,
      "Foo.swift",
      `import Foundation
import MobileUseProtocol
import MobileUseTransport`,
    );
    expect(unguarded).toHaveLength(2);
    expect(unguarded[0]).toContain(
      "Wrap internal MobileUse imports in #if !MOBILEUSE_SINGLE_MODULE for CocoaPods single-module builds.",
    );
    expect(unguarded[1]).toContain("unguarded import MobileUseTransport");

    expect(
      checkSwiftSingleModuleImports(
        swift,
        "ElseBranch.swift",
        `#if !MOBILEUSE_SINGLE_MODULE
import MobileUseProtocol
#else
import MobileUseCore
#endif`,
      ),
    ).toHaveLength(1);

    expect(
      checkSwiftSingleModuleImports(
        swift,
        "OrBranch.swift",
        `#if !MOBILEUSE_SINGLE_MODULE || DEBUG
import MobileUseProtocol
#endif`,
      ),
    ).toHaveLength(1);
  });
});
