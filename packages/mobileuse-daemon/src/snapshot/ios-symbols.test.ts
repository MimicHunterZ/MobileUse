import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { symbolizeCreation } from "./ios-symbols.ts";

function atos(output: string, status = 0) {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-atos-"));
  const tool = join(dir, "xcrun");
  vi.stubEnv("PATH", dir);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(
    tool,
    `#!/bin/sh
printf '%s\\n' "$@" > "$0.argv"
printf '%s\\n' '${output}'
exit ${status}
`,
    { mode: 0o700 },
  );
  return () => readFileSync(`${tool}.argv`, "utf8").trim().split("\n");
}

it.skipIf(process.platform === "win32")(
  "keeps ordered source frames from the live process, including paths with spaces or colons",
  async () => {
    const args = atos(
      [
        "0x1234 (in App)",
        "create() (in App.debug.dylib) (/Root/目录 A/Host.swift:7)",
        "invalid (in App) (/zero.swift:0)",
        "unsafe (in App) (/huge.swift:9007199254740992)",
        "configure(_:label:) (in Framework) (/a:b/File.m:42)",
      ].join("\n"),
    );
    const result = await symbolizeCreation(31, ["0x1234", "0x1235"], new AbortController().signal);
    expect(args()).toEqual(["atos", "-p", "31", "-fullPath", "0x1234", "0x1235"]);
    expect(result).toEqual({
      kind: "uiKit",
      resolution: "live",
      calls: [
        { sourcePath: "/Root/目录 A/Host.swift", line: 7, symbol: "create()" },
        { sourcePath: "/a:b/File.m", line: 42, symbol: "configure(_:label:)" },
      ],
    });
  },
);

it.skipIf(process.platform === "win32").each([
  [0, "No source lines"],
  [1, "Could not symbolicate"],
] as const)(
  "distinguishes missing symbols from a tool failure (exit %i)",
  async (status, reason) => {
    atos("0x1234", status);
    await expect(
      symbolizeCreation(31, ["0x1234"], new AbortController().signal),
    ).resolves.toMatchObject({ kind: "unavailable", reason: expect.stringContaining(reason) });
    const controller = new AbortController();
    controller.abort();
    await expect(symbolizeCreation(31, ["0x1234"], controller.signal)).rejects.toBe(
      controller.signal.reason,
    );
  },
);
