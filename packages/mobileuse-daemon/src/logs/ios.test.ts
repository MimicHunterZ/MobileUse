import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { applicationSuffixes } from "./ios.ts";

it.runIf(process.platform === "darwin")(
  "includes alternate executable paths for a shared Mach-O image in the history predicate",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "mobileuse-ios-log-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const paths = new Map<string, string>();
    for (const [app, binary] of [
      ["One", "/bin/ls"],
      ["Two", "/bin/ls"],
      ["Other", "/bin/cat"],
    ] as const) {
      const directory = join(root, "Containers/Bundle/Application", `${app}.app`);
      mkdirSync(directory, { recursive: true });
      const path = join(directory, "Host");
      symlinkSync(binary, path);
      paths.set(path, app);
    }
    const candidates = await applicationSuffixes(paths, ["Two"], new AbortController().signal);
    expect(candidates.sort()).toEqual(["/One.app/Host", "/Two.app/Host"]);
  },
);
