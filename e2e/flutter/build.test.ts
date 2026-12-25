import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  vi.resetModules();
});

it.each([
  ["spm", "dynamic", "ios_snapshot_demo"],
  ["cocoapods", "dynamic", "dynamic/ios_snapshot_demo_cocoapods"],
  ["cocoapods", "static", "static/ios_snapshot_demo_cocoapods"],
])("resolves the %s %s iOS build directory only on demand", async (pm, linkage, name) => {
  vi.stubEnv("MOBILEUSE_E2E_PLATFORM", "ios");
  vi.stubEnv("MOBILEUSE_IOS_FLUTTER_PM", pm);
  vi.stubEnv("MOBILEUSE_IOS_COCOAPODS_LINKAGE", linkage);
  const revision = "0123456789abcdef";
  vi.mocked(execFileSync).mockReturnValue(JSON.stringify({ frameworkRevision: revision }));

  const { projectDir } = await import("./build.ts");
  expect(execFileSync).not.toHaveBeenCalled();
  const expected = join(import.meta.dirname, "build", revision.slice(0, 12), name);
  expect(projectDir()).toBe(expected);
  expect(projectDir()).toBe(expected);
  expect(execFileSync).toHaveBeenCalledExactlyOnceWith("flutter", ["--version", "--machine"], {
    encoding: "utf8",
  });
});

it("resolves Android's build directory without invoking Flutter", async () => {
  vi.stubEnv("MOBILEUSE_E2E_PLATFORM", "android");

  const { projectDir } = await import("./build.ts");
  expect(projectDir()).toBe(join(import.meta.dirname, "build", "snapshot_demo"));
  expect(execFileSync).not.toHaveBeenCalled();
});
