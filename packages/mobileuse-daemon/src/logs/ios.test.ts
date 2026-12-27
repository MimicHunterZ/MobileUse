import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it, onTestFinished } from "vitest";
import { imageOwners } from "./ios.ts";

it.runIf(process.platform === "darwin")(
  "only infers a previous installation from a complete set of unambiguous images",
  async () => {
    const signal = new AbortController().signal;
    const binary = "/bin/ls";
    const image = execFileSync("xcrun", ["otool", "-l", binary], { encoding: "utf8" });
    const uuid = /^\s+uuid ([\dA-F-]+)$/m.exec(image)?.[1];
    assert(uuid);
    const paths = new Map([[binary, "first"]]);
    expect((await imageOwners(paths, signal)).get(uuid)).toBe("first");
    const other = join(tmpdir(), randomUUID());
    paths.set(other, "second");
    expect((await imageOwners(paths, signal)).size).toBe(0);
    symlinkSync(binary, other);
    onTestFinished(() => unlinkSync(other));
    expect((await imageOwners(paths, signal)).get(uuid)).toBeNull();
  },
);
