import { afterAll, describe, expect, it } from "vitest";
import { checkImport, checkNative, checkSource } from "./check-layers.ts";
import { createParser } from "./native-parser.ts";

describe("workspace layers", () => {
  const cli = "@mimichunterz/mobileuse";
  const rpc = "packages/rpc/src/connection.ts";
  it("checks manifest dependencies as well as source imports", () => {
    expect(checkImport("packages/protocol/package.json", `${cli}-rpc`, 1)).toHaveLength(1);
    expect(checkImport("packages/mused/package.json", `${cli}-rpc`, 1)).toEqual([]);
  });
  it.each([
    `import type {X} from "${cli}"`,
    `export {X} from "${cli}-mused"`,
    `export * from "${cli}-protocol/src/index"`,
    `const mod = import("${cli}-mused")`,
    'import "../../../protocol/schema/index.ts"',
    'import "../../protocol/src/index.ts"',
    `type X=import("${cli}").X`,
    `import.meta.resolve("${cli}-mused/daemon-bin")`,
  ])("rejects %s", (source) => expect(checkSource(rpc, source)).toHaveLength(1));
  it("allows declared public entries and the protocol schema bridge", () => {
    expect(
      checkSource(
        "packages/cli/src/daemon-client.ts",
        `import.meta.resolve("${cli}-mused/daemon-bin")`,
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
  it("checks Swift target names and explicit references", () => {
    expect(
      spm(
        '.target(name: "MobileUseCore", dependencies: ["MobileUseProtocol", "MobileUseRuntime"]), .testTarget(name: "Tests", dependencies: ["MobileUse"])',
      ),
    ).toEqual([]);
    expect(
      spm(
        '.target(name: "MobileUseCore", dependencies: [/* ok */ "MobileUseProtocol", .target(name: "MobileUseUIKit")])',
      ),
    ).toHaveLength(1);
    expect(spm('.target(name: "MobileUseProtocol", dependencies: ["MobileUseCore"])')).toHaveLength(
      1,
    );
    expect(spm('.target(name: "MobileUseCore", dependencies: deps)')).toHaveLength(1);
  });
});
