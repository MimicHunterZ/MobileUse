import { globSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { expect, it } from "vitest";

it("exposes every iOS SDK source to CocoaPods through a tracked relative file link", () => {
  const sdk = join(import.meta.dirname, "../../sdk/ios/Sources");
  const links = join(import.meta.dirname, "../../sdk/flutter/mobileuse_flutter/ios/Native");
  const sources = (cwd: string) => globSync("**/*.{swift,h,m}", { cwd }).sort();
  const files = sources(sdk);
  expect(files.length).toBeGreaterThan(0);
  expect(sources(links)).toEqual(files);
  for (const file of files) {
    const link = join(links, file);
    expect(isAbsolute(readlinkSync(link))).toBe(false);
    expect(realpathSync(link)).toBe(realpathSync(join(sdk, file)));
  }
});
