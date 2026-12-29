import { expect, it, vi } from "vitest";
import { events, historyOwners, records } from "../src/logs/ios-events.ts";
import { output, readChunks } from "../src/logs/platform.ts";
import oslog from "./fixtures/oslog/samples.json" with { type: "json" };
import { rawLogInput, withLogCli } from "./log-replay.ts";

vi.mock(import("../src/logs/platform.ts"), async (original) => ({
  ...(await original()),
  output: vi.fn(),
  readChunks: vi.fn(),
}));
const first = "io.github.mimichunterz.mobileuse.console.first";
const second = "io.github.mimichunterz.mobileuse.console.second";

it("covers each OSLog version used by the Console demo", () => {
  expect(oslog.format).toBe(1);
  expect(oslog.samples.map((s) => s.version)).toEqual(["18.5", "26.0.1", "26.5"]);
});

for (const sample of oslog.samples) {
  const { version, model, firstPid, secondPid, executableUUID } = sample;
  const file = `oslog/console-${version}`;
  const raw = rawLogInput(`${file}.ndjson.gz`, sample.sha256);
  const apps = rawLogInput(`${file}.plist.gz`, sample.appsSHA256).toString();
  const launches = [
    [first, firstPid],
    [second, secondPid],
  ] as const;

  it(`uses the RunningBoard identity across iOS ${version} log batches`, () => {
    const batch = events(raw.toString().trimEnd().split("\n"));
    expect(batch).toHaveLength(sample.lines.length);
    expect(new Set(batch.map((e) => e.uuid))).toEqual(new Set([executableUUID]));
    const paths = new Set(batch.map((e) => e.image));
    expect(paths.size).toBe(1);
    expect(apps).not.toContain(first);
    expect(apps).toContain(second);
    const owner = historyOwners();
    // Force every record into its own batch, including the system handshake.
    const all = batch.flatMap((event) => records([event], new Map(), owner));
    const demo = all.filter((r) => r.subsystem === "org.example.console");
    expect(demo).toEqual(
      launches.flatMap(([app, pid]) => [
        expect.objectContaining({
          app,
          pid,
          level: "info",
          tag: "Login",
          message: `Console-${pid} notice`,
        }),
        expect.objectContaining({
          app,
          pid,
          level: "error",
          tag: "Auth",
          message: `Console-${pid} error\nsecond line`,
        }),
      ]),
    );
  });

  it.runIf(process.platform === "darwin")(
    `CLI reads iOS ${version} history after uninstall`,
    async () => {
      // Keep the real plist conversion and NDJSON reader. Never invoke a live simulator.
      const platform =
        await vi.importActual<typeof import("../src/logs/platform.ts")>("../src/logs/platform.ts");
      const id = "oslog-replay";
      await withLogCli(
        { id, platform: "ios", model, osVersion: version, state: "online" },
        async (invoke) => {
          async function history(...bundles: string[]) {
            const list = vi
              .mocked(output)
              .mockReset()
              .mockResolvedValueOnce(apps)
              .mockImplementationOnce(async (file, args, signal, input) => {
                expect(file).toBe("/usr/bin/plutil");
                expect(input).toBe(apps);
                return platform.output(file, args, signal, input);
              });
            const stream = vi
              .mocked(readChunks)
              .mockReset()
              .mockImplementationOnce(async function* () {
                for (let i = 0; i < raw.length; i += 137) yield raw.subarray(i, i + 137);
              });
            const text = await invoke(
              ...bundles.flatMap((app) => ["--app", app]),
              "--tag",
              "Auth",
              "--tag",
              "Login",
              "--text",
              "Console-",
            );
            expect(list).toHaveBeenCalledTimes(2);
            expect(list).toHaveBeenNthCalledWith(
              1,
              "xcrun",
              ["simctl", "listapps", id],
              expect.any(AbortSignal),
            );
            expect(stream).toHaveBeenCalledExactlyOnceWith(
              "xcrun",
              ["simctl", "spawn", id, ...oslog.show],
              expect.any(AbortSignal),
            );
            return text
              .trimEnd()
              .split("\n")
              .map((line) => JSON.parse(line));
          }
          const both = await history(first, second);
          const source = {
            source: "oslog",
            process: "Host",
            library: "Host",
            subsystem: "org.example.console",
          };
          expect(both).toMatchObject(
            launches.flatMap(([app, pid]) => [
              {
                ...source,
                app,
                pid,
                category: "Login",
                nativeLevel: "Default",
                message: `Console-${pid} notice`,
              },
              {
                ...source,
                app,
                pid,
                category: "Auth",
                nativeLevel: "Error",
                message: `Console-${pid} error\nsecond line`,
              },
            ]),
          );
          expect(await history(first)).toEqual(both.slice(0, 2));
          expect(await history(second)).toEqual(both.slice(2));
        },
      );
    },
    15000,
  );
}
