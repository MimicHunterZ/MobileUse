import { execFileSync } from "node:child_process";
import { join } from "node:path";

export const {
  MOBILEUSE_IOS_FLUTTER_PM: pm = "spm",
  MOBILEUSE_IOS_COCOAPODS_LINKAGE: linkage = "dynamic",
} = process.env;

// Xcode caches precompiled Flutter headers by project path across builds.
export function iosProject(): string {
  if (pm !== "spm" && pm !== "cocoapods")
    throw new Error(`Invalid MOBILEUSE_IOS_FLUTTER_PM: ${pm}`);
  if (pm === "cocoapods" && linkage !== "dynamic" && linkage !== "static")
    throw new Error(`Invalid MOBILEUSE_IOS_COCOAPODS_LINKAGE: ${linkage}`);
  const { frameworkRevision } = JSON.parse(
    execFileSync("flutter", ["--version", "--machine"], { encoding: "utf8" }),
  );
  if (!/^[a-f0-9]{10,40}$/.test(frameworkRevision)) throw new Error("Missing Flutter revision");
  return join(
    import.meta.dirname,
    "build",
    frameworkRevision.slice(0, 12),
    pm === "spm" ? "ios_snapshot_demo" : `${linkage}/ios_snapshot_demo_cocoapods`,
  );
}

if (import.meta.main) console.log(iosProject());
