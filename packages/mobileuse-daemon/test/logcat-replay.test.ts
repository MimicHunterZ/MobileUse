import { expect, it, vi } from "vitest";
import { output, readChunks } from "../src/logs/platform.ts";
import logcat from "./fixtures/logcat/samples.json" with { type: "json" };
import { rawLogInput, withLogCli } from "./log-replay.ts";

// The Demo has no SDK and has already exited. Replace only the two adb reads.
vi.mock("../src/logs/platform.ts", () => ({ output: vi.fn(), readChunks: vi.fn() }));
const app = "io.github.mimichunterz.mobileuse.demo.logs";

it.each(logcat.samples)(
  "CLI attributes API $api records after process exit",
  async (sample) => {
    const { api, pid, uid, fingerprint } = sample;
    const file = `logcat/api-${api}`;
    const info = rawLogInput(`${file}.txt.gz`, sample.identitiesSHA256);
    const bytes = rawLogInput(`${file}.bin.gz`, sample.sha256);
    const model = fingerprint.split("/")[1];
    const osVersion = fingerprint.split(":")[1]?.split("/")[0];
    if (!model || !osVersion) throw new Error(`Bad device fingerprint: ${fingerprint}`);
    const id = "logcat-replay";
    const transportId = "1";
    const prefix = ["-t", transportId, "shell", "-T"];
    await withLogCli(
      { id, platform: "android", transportId, model, osVersion, state: "online" },
      async (invoke) => {
        async function logs(since: string, level: string) {
          const metadata = vi.mocked(output).mockReset().mockResolvedValueOnce(info.toString());
          const stream = vi
            .mocked(readChunks)
            .mockReset()
            .mockImplementationOnce(async function* () {
              yield bytes.subarray(0, 3);
              yield bytes.subarray(3);
            });
          const stdout = await invoke(
            "--since",
            since,
            "--app",
            app,
            "--pid",
            String(pid),
            "--tag",
            "Login",
            "--tag",
            "Auth",
            "--level",
            level,
          );
          expect(metadata).toHaveBeenCalledExactlyOnceWith(
            "adb",
            [...prefix, logcat.identities],
            expect.any(AbortSignal),
          );
          expect(stream).toHaveBeenCalledExactlyOnceWith(
            "adb",
            [...prefix, logcat.logcat],
            expect.any(AbortSignal),
            undefined,
          );
          expect(metadata).toHaveBeenCalledBefore(stream);
          return stdout;
        }
        const history = await logs("2m", "info");
        const rows = history
          .trimEnd()
          .split("\n")
          .map((line) => JSON.parse(line));
        const token = `Console-${pid}`;
        const common = { pid, uid, app, tid: pid, source: "logcat", buffer: "main" };
        expect(rows).toMatchObject([
          { ...common, level: "info", tag: "Login", message: `${token} info` },
          { ...common, level: "warn", tag: "Login", message: `${token} warning` },
          { ...common, level: "error", tag: "Auth", message: `${token} error\nsecond line` },
        ]);
        for (const row of rows) expect(row).not.toHaveProperty("process");
        expect(JSON.parse(await logs("2m", "error"))).toEqual(rows[2]);
        expect(await logs("1ms", "info")).toBe("");
      },
    );
  },
  15000,
);
