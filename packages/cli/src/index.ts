import { getDaemonMetadata } from "@mimichunterz/mobileuse-mused";

export const CLI_VERSION = "0.1.0";

export function runCli(argv: readonly string[]): { exitCode: number; stdout: string } {
  if (argv.includes("--version") || argv.includes("-v")) {
    const daemon = getDaemonMetadata();
    return {
      exitCode: 0,
      stdout: `${JSON.stringify({
        ok: true,
        command: "version",
        data: {
          cli: CLI_VERSION,
          daemon: daemon.version,
          protocol: daemon.protocol,
        },
        meta: { schema: "muse.v1" },
      })}\n`,
    };
  }

  return {
    exitCode: 0,
    stdout: `${JSON.stringify({
      ok: true,
      command: "help",
      data: {
        usage: "muse [--version]",
        note: "M0 skeleton — subcommands are implemented starting in M1.",
      },
      meta: { schema: "muse.v1" },
    })}\n`,
  };
}
