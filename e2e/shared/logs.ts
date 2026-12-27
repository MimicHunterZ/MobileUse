import { spawnSync } from "node:child_process";
import { checkSchema, type LogRecord, LogRecordSchema } from "@mimichunterz/mobileuse-protocol";
import { expect, onTestFinished } from "vitest";
import { CLI, type MobileUse } from "./cli.ts";

export function parseLog(line: string): LogRecord {
  const row: unknown = JSON.parse(line);
  if (!checkSchema(LogRecordSchema, row)) throw new Error(`Invalid log: ${line}`);
  return row;
}

export function history(cli: MobileUse, ...filters: string[]) {
  const { code, stdout, stderr } = cli.raw("logs", ...filters);
  expect(code, stderr).toBe(0);
  expect(stderr).toBe("");
  if (!stdout) return [];
  expect(stdout.endsWith("\n")).toBe(true);
  return stdout.trimEnd().split("\n").map(parseLog);
}

export function checkHistory(cli: MobileUse, app: string, pid: number) {
  const token = `Console-${pid}`;
  const filters = [
    "--app",
    app,
    "--tag",
    "Auth",
    "--tag",
    "Login",
    "--pid",
    String(pid),
    "--text",
    token,
  ];
  const rows = history(cli, ...filters, "--since", "2m", "--level", "error");
  expect(rows).toMatchObject([
    { pid, app, tag: "Auth", level: "error", message: `${token} error\nsecond line` },
  ]);
  const row = rows[0];
  expect(row?.timestamp).toMatch(/Z$/);
  expect(
    history(cli, ...filters, "--tid", String(row?.tid), "--level", "info").length,
  ).toBeGreaterThan(1);
  expect(history(cli, ...filters, "--since", "1ms")).toEqual([]);
  const script = `const list=[];await mobileuse.logs({app:${JSON.stringify(app)},tag:["Login","Auth"],pid:${pid},text:"${token}",since:"2m",level:"error",onRecord(row){list.push(row);return false}});return list`;
  expect(cli("run", script)).toEqual(rows);
  return row;
}

export function checkLogCallbacks(cli: MobileUse) {
  const record = `await mobileuse.logs({
    onRecord() {
      throw new TypeError("record")
    }
  })`;
  const ready = `await mobileuse.logs({
    follow: true, onRecord() {},
    async onReady() {
      await Promise.resolve()
      throw new RangeError("ready")
    }
  })`;
  const marker = `const { proxy, revoke } = Proxy.revocable({}, {})
  const marker = Object.create(proxy)
  revoke()
  try {
    await mobileuse.logs({ follow: true, onRecord() {}, onReady() { throw marker } })
  } catch (error) {
    if (error === marker) throw new Error("caught original value")
  }`;
  for (const [script, name, line] of [
    [record, "TypeError", 3],
    [ready, "RangeError", 5],
    [marker, "Error", 7],
  ] as const) {
    expect(cli.error(1, "run", script)).toMatchObject({
      code: "INTERNAL",
      data: {
        name,
        source: "<inline>",
        line,
        stack: expect.stringContaining(`<inline>:${line}:`),
        commands: [{ command: "logs", status: "failed", code: "INTERNAL" }],
      },
    });
  }

  const { deviceId } = cli("locks").locks[0];
  const nested = `await mobileuse.logs({
    follow: true, onRecord() {},
    async onReady() {
      try { await mobileuse.lock({ device: ${JSON.stringify(deviceId)} }) }
      catch (error) {
        error.code = "INTERNAL"
        error.data.deviceId = error.cause.data.deviceId = "changed"
        throw error
      }
    }
  })`;
  expect(cli.error(1, "run", nested).data.commands).toMatchObject(
    ["logs", "lock"].map((command) => ({
      command,
      status: "failed",
      code: "DEVICE_BUSY",
      data: { deviceId },
    })),
  );

  for (const wait of [
    "await gate.promise",
    "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2100)",
  ]) {
    const script = `
      const gate = Promise.withResolvers()
      let calls = 0
      try {
        await mobileuse.logs({
          timeout: "2s",
          async onRecord() {
            if (++calls === 1) ${wait}
          }
        })
      } catch (error) {
        gate.resolve()
        await new Promise(resolve => setImmediate(resolve))
        return { code: error.code, calls }
      }`;
    expect(cli("run", script), wait).toEqual({ code: "TIMEOUT", calls: 1 });
  }

  const result = cli(
    "run",
    `
    import { execFileSync } from "node:child_process"
    let calls = 0, unlock
    try {
      await mobileuse.logs({
        onRecord() {
          if (++calls !== 1) return
          const json = execFileSync(process.execPath, [${JSON.stringify(CLI)}, "unlock"], { encoding: "utf8" })
          unlock = JSON.parse(json).data
        }
      })
    } catch (error) {
      return { code: error.code, calls, unlock }
    }`,
  );
  if (result?.unlock?.released)
    cli.env.MOBILEUSE_LOCK = cli("lock", "-d", result.unlock.deviceId).lockId;
  expect(result).toMatchObject({ code: "LOCK_REQUIRED", calls: 1, unlock: { released: true } });
}

export function checkClosedLaunchPipe(cli: MobileUse, app: string) {
  const result = spawnSync(
    "bash",
    [
      "-o",
      "pipefail",
      "-c",
      '"$@" | true',
      "bash",
      process.execPath,
      CLI,
      "logs",
      "--app",
      app,
      "--launch",
      "--follow",
    ],
    { env: cli.env, encoding: "utf8" },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
}

export function listen(cli: MobileUse, ...options: string[]) {
  const started = Date.now();
  const child = cli.start("logs", "--follow", ...options);
  let stdout = "",
    stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
  });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  onTestFinished(async () => {
    child.kill();
    await closed;
  });
  return {
    child,
    closed,
    get elapsed() {
      return Date.now() - started;
    },
    get stderr() {
      return stderr;
    },
    get stdout() {
      return stdout;
    },
    get records() {
      return stdout.split("\n").slice(0, -1).map(parseLog);
    },
    async ready() {
      await expect.poll(() => stderr.split("\n")[0], { timeout: 10000 }).toBe('{"ready":true}');
    },
  };
}

export async function checkCleanup(
  cli: MobileUse,
  device: string,
  readers: () => string[],
  emit?: () => void,
) {
  const before = new Set(readers());
  const active = () => readers().filter((pid) => !before.has(pid));
  const silent = ["--tag", "NoMatchesForThisLogTest"];
  for (const mode of ["busy", "quiet", "cancel", "pipe", "unlock"]) {
    const trial = listen(
      cli,
      ...(mode === "busy" ? [] : silent),
      "--timeout",
      mode === "busy" || mode === "quiet" ? "4s" : "15s",
    );
    await trial.ready();
    expect(active().length, mode).toBeGreaterThan(0);
    if (mode === "cancel") trial.child.kill();
    if (mode === "pipe") trial.child.stdout.destroy();
    if (mode === "unlock") cli("unlock");
    const traffic = mode === "busy" && emit ? setInterval(emit, 300) : undefined;
    const code = await trial.closed.finally(() => clearInterval(traffic));
    if (mode === "busy" || mode === "quiet") {
      expect(code, trial.stderr).toBe(7);
      expect(trial.stderr).toContain('"TIMEOUT"');
      expect(trial.elapsed).toBeGreaterThanOrEqual(3900);
      expect(trial.elapsed).toBeLessThan(6500);
    } else if (mode === "unlock") {
      expect(code).toBe(4);
      expect(trial.stderr).toContain('"LOCK_REQUIRED"');
      cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
    } else if (mode === "pipe") expect(code, trial.stderr).toBe(0);
    else expect(trial.child.signalCode).toBe("SIGTERM");
    if (mode === "busy") expect(trial.records.length).toBeGreaterThan(0);
    else expect(trial.stdout).toBe("");
    await expect.poll(active, { timeout: 5000 }).toEqual([]);
  }
}
