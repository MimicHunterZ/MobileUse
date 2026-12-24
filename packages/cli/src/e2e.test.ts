import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DeviceDiscoveryBackend,
  MusedServer,
  resolveMusePaths,
} from "@mimichunterz/mobileuse-mused";
import * as protocol from "@mimichunterz/mobileuse-protocol";
import {
  DaemonMethod,
  type DaemonMethodName,
  type JsonValue,
  PROTOCOL_VERSION,
  type RawNode,
  SdkMethod,
  type UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { runCli } from "./index.ts";

const SAMPLE_TREE: UiGetTreeResult = {
  screen: {
    width: 1080,
    height: 2400,
    unit: "px",
    scale: 2.625,
    rotation: 0,
  },
  roots: [
    {
      id: 1,
      className: "com.android.internal.policy.DecorView",
      simpleName: "DecorView",
      bounds: { x: 0, y: 0, width: 1080, height: 2400 },
      state: { enabled: true },
      actions: [],
      origin: "view",
      children: [
        {
          id: 2,
          className: "android.widget.FrameLayout",
          simpleName: "FrameLayout",
          bounds: { x: 0, y: 0, width: 1080, height: 2400 },
          state: { enabled: true },
          actions: [],
          origin: "view",
          children: [
            {
              id: 4,
              className: "android.widget.EditText",
              simpleName: "EditText",
              text: "alice",
              testId: "input_user",
              hint: "用户名",
              bounds: { x: 40, y: 200, width: 1000, height: 120 },
              state: { enabled: true, focused: true },
              actions: ["click", "setText"],
              origin: "view",
            },
            {
              id: 5,
              className: "android.widget.LinearLayout",
              simpleName: "LinearLayout",
              bounds: { x: 40, y: 360, width: 1000, height: 120 },
              state: { enabled: true },
              actions: ["click"],
              origin: "view",
              children: [
                {
                  id: 6,
                  className: "android.widget.TextView",
                  simpleName: "TextView",
                  text: "登录",
                  bounds: { x: 460, y: 390, width: 160, height: 60 },
                  state: { enabled: true },
                  actions: [],
                  origin: "view",
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

describe("muse CLI + mused + fake Android SDK end-to-end", () => {
  let captures = 0;
  let snapshot: UiGetTreeResult;
  let tmpHome: string;
  let fakeSdkServer: Server;
  let fakeSdkPort: number;
  let daemon: MusedServer;
  let stopped: Promise<void>;
  const sdkConnections: RpcConnection[] = [];

  beforeEach(async () => {
    captures = 0;
    snapshot = SAMPLE_TREE;
    tmpHome = mkdtempSync(join(tmpdir(), "muse-e2e-"));

    // Start a fake SDK TCP server speaking the exact MobileUse wire protocol
    fakeSdkServer = createServer((socket) => {
      const rpc = new RpcConnection(socket);
      sdkConnections.push(rpc);

      rpc.onRequest(async (req) => {
        if (req.method === SdkMethod.UI_GET_TREE) {
          expect(req.params).toMatchObject({ includeHidden: true });
          captures++;
          return snapshot as unknown as JsonValue;
        }
        if (req.method === SdkMethod.UI_LOCATE)
          return { kind: "unavailable", reason: "No source metadata" };
        throw new RpcProtocolError("UNSUPPORTED", `Unsupported method ${req.method}`);
      });

      rpc.sendEvent(SdkMethod.SESSION_HELLO, {
        protocol: PROTOCOL_VERSION,
        sdk: { version: "0.1.0", platform: "android" },
        app: { id: "com.example.demo", name: "Demo", version: "1.0.0", pid: 4242 },
        device: { osVersion: "15", model: "Pixel 8", simulatorUdid: null },
        screen: SAMPLE_TREE.screen,
        foreground: true,
        modules: [{ name: "ui", version: 1, methods: ["getTree", protocol.SdkModule.UI.LOCATE] }],
      });
    });

    await new Promise<void>((resolve) => {
      fakeSdkServer.listen(0, "127.0.0.1", () => {
        fakeSdkPort = (fakeSdkServer.address() as AddressInfo).port;
        resolve();
      });
    });

    const fakeBackend: DeviceDiscoveryBackend = {
      watchDevices(onDevices) {
        queueMicrotask(() =>
          onDevices([
            {
              id: "emulator-5554",
              platform: "android",
              transportId: "1",
              model: "Pixel 8",
              osVersion: "15",
              state: "online",
            },
          ]),
        );
        return { close() {} };
      },
      async listAppSockets(deviceId) {
        return [{ deviceId, socketName: "mobileuse_4242", pid: 4242 }];
      },
      async openForward() {
        return {
          host: "127.0.0.1",
          port: fakeSdkPort,
          async close() {},
        };
      },
      async drainForwards() {},
    };

    const paths = resolveMusePaths(tmpHome);
    stopped = new Promise<void>((resolve) => {
      daemon = new MusedServer({ paths, backend: fakeBackend, onStopRequested: resolve });
    });
    await daemon.start();
  });

  afterEach(async () => {
    for (const c of sdkConnections.splice(0)) {
      c.close();
    }
    await daemon.stop();
    await new Promise<void>((resolve) => fakeSdkServer.close(() => resolve()));
    rmSync(tmpHome, { recursive: true, force: true });
  });

  it("dispatches every daemon method with its parameter and result schemas", async () => {
    const cli = new RpcConnection(createConnection(daemon.paths.socketPath));
    const checked = new Set<DaemonMethodName>();
    type Schema = Parameters<typeof protocol.checkSchema>[0];
    async function request<S extends Schema>(
      method: DaemonMethodName,
      paramsSchema: Schema,
      params: Record<string, JsonValue>,
      resultSchema: S,
    ) {
      const invalid = { ...params, unexpected: true };
      expect(protocol.checkSchema(paramsSchema, invalid), method).toBe(false);
      await expect(cli.request(method, invalid), method).rejects.toMatchObject({
        code: "INVALID_ARGS",
      });
      expect(protocol.checkSchema(paramsSchema, params), method).toBe(true);
      const result: unknown = await cli.request(method, params);
      assert(protocol.checkSchema(resultSchema, result), method);
      checked.add(method);
      return result;
    }

    try {
      const device = "emulator-5554";
      const empty = protocol.EmptyParamsSchema;
      await request(
        DaemonMethod.CLI_HELLO,
        protocol.CliHelloParamsSchema,
        { protocol: PROTOCOL_VERSION },
        protocol.CliHelloResultSchema,
      );
      await request(DaemonMethod.DAEMON_STATUS, empty, {}, protocol.DaemonStatusResultSchema);
      await request(DaemonMethod.DEVICES_LIST, empty, {}, protocol.DevicesListResultSchema);
      await request(
        DaemonMethod.APPS_LIST,
        protocol.AppsListParamsSchema,
        { device },
        protocol.AppsListResultSchema,
      );
      const lease = await request(
        DaemonMethod.LOCK_ACQUIRE,
        protocol.LockAcquireParamsSchema,
        { device, ttl: "1m", note: "contract" },
        protocol.LockViewSchema,
      );
      const lock = lease.lockId;
      await request(DaemonMethod.LOCK_LIST, empty, {}, protocol.LockListResultSchema);
      await request(
        DaemonMethod.TREE_GET,
        protocol.TreeGetParamsSchema,
        { lock, format: "yaml" },
        protocol.TreeGetYamlResultSchema,
      );
      await request(
        DaemonMethod.TREE_GET,
        protocol.TreeGetParamsSchema,
        { lock, format: "text" },
        protocol.TreeGetTextResultSchema,
      );
      await request(
        DaemonMethod.TREE_GET,
        protocol.TreeGetParamsSchema,
        { lock, format: "json" },
        protocol.TreeGetJsonResultSchema,
      );
      const result = await request(
        DaemonMethod.FIND,
        protocol.FindParamsSchema,
        { lock, text: "alice" },
        protocol.FindResultSchema,
      );
      const match = result.matches[0];
      assert(match);
      await request(
        DaemonMethod.LOCATE,
        protocol.LocateParamsSchema,
        { lock, ref: Number(match.ref.slice(1)) },
        protocol.LocateResultSchema,
      );
      const tap = { lock, action: "tap", target: { x: 10, y: 20 }, deadlineMs: Date.now() + 10000 };
      const key = { lock, action: "key", key: "HOME", deadlineMs: tap.deadlineMs };
      const swipe = { ...tap, action: "swipe", durationMs: 300 };
      const drag = { ...swipe, action: "drag", holdMs: 0, pauseMs: 0 };
      const longpress = { ...tap, action: "longpress" };
      expect(protocol.checkSchema(protocol.InputParamsSchema, tap)).toBe(true);
      for (const data of [
        { delivery: "unknown" },
        { delivery: "not_sent", release: "confirmed" },
      ]) {
        expect(protocol.checkSchema(protocol.InputErrorDataSchema, data)).toBe(false);
      }
      for (const [params, code] of [
        [key, "UNSUPPORTED"],
        [{ ...key, key: "DEL" }, "INVALID_ARGS"],
        [{ ...key, target: tap.target }, "INVALID_ARGS"],
        [{ ...key, target: { ref: 1 } }, "INVALID_ARGS"],
        [{ ...key, durationMs: 50 }, "INVALID_ARGS"],
        [{ ...tap, unexpected: true }, "INVALID_ARGS"],
        [{ ...tap, durationMs: 800 }, "INVALID_ARGS"],
        [drag, "INVALID_ARGS"],
        [{ ...drag, end: { ref: 5 }, direction: "up" }, "INVALID_ARGS"],
        [{ ...drag, end: { ref: 5 }, pauseMs: -1 }, "INVALID_ARGS"],
        [{ ...drag, target: "center", direction: "up" }, "INVALID_ARGS"],
        [{ ...drag, direction: "up" }, "UNSUPPORTED"],
        [{ ...drag, target: { ref: 1 }, end: { ref: 5 } }, "UNSUPPORTED"],
        [swipe, "INVALID_ARGS"],
        [{ ...swipe, direction: "up", distance: 1.2 }, "INVALID_ARGS"],
        [{ ...swipe, direction: "up", end: { x: 2, y: 8 } }, "INVALID_ARGS"],
        [{ ...swipe, target: { ref: 1 }, end: { x: 2, y: 8 } }, "INVALID_ARGS"],
        [{ ...swipe, target: "center", direction: "up" }, "UNSUPPORTED"],
        [{ ...swipe, end: { x: 2, y: 8 } }, "UNSUPPORTED"],
        [longpress, "INVALID_ARGS"],
        [{ ...longpress, durationMs: 0 }, "INVALID_ARGS"],
        [{ ...longpress, durationMs: 1.5 }, "INVALID_ARGS"],
        [{ ...longpress, durationMs: 2147483648 }, "INVALID_ARGS"],
        [{ ...longpress, durationMs: 2147483647 }, "UNSUPPORTED"],
        [{ ...tap, target: { x: -1, y: 0 } }, "INVALID_ARGS"],
        [{ ...tap, target: { x: 1, y: 0, ref: 2 } }, "INVALID_ARGS"],
        [{ ...tap, deadlineMs: 1 }, "TIMEOUT"],
        [tap, "UNSUPPORTED"],
      ] as const) {
        await expect(cli.request(DaemonMethod.INPUT, params)).rejects.toMatchObject({
          code,
          data: { delivery: "not_sent" },
        });
      }
      checked.add(DaemonMethod.INPUT);
      await expect(
        cli.request(DaemonMethod.EVAL, {
          lock,
          code: "app.packageName",
          thread: "worker",
          deadlineMs: Date.now() + 10_000,
        }),
      ).rejects.toMatchObject({ code: "UNSUPPORTED", data: { execution: "not_started" } });
      checked.add(DaemonMethod.EVAL);
      await request(
        DaemonMethod.LOCK_RELEASE,
        protocol.LockReleaseParamsSchema,
        { lock },
        protocol.LockReleaseResultSchema,
      );
      await request(DaemonMethod.DAEMON_STOP, empty, {}, protocol.DaemonStopResultSchema);
      await stopped;
      expect([...checked].sort()).toEqual(Object.values(DaemonMethod).sort());
    } finally {
      cli.close();
    }
  });

  function checkReport(text: string, yaml: string, ref: number) {
    execFileSync(process.execPath, [join(import.meta.dirname, "../../../e2e/check-review.mjs")], {
      input: JSON.stringify({ output: join(tmpHome, "review.html"), text, yaml, ref }),
    });
  }

  it.each([2500, 6000])("persists and queries a %i-level Flutter tree over RPC", async (depth) => {
    const leaf: RawNode = {
      id: depth,
      origin: "flutter",
      className: "flutter.Text",
      simpleName: "Text",
      text: "底部",
      bounds: { x: 0, y: 0, width: 1, height: 1 },
      state: { enabled: true },
      actions: [],
    };
    let root = leaf;
    for (let id = depth - 1; id > 0; id--) {
      root = {
        id,
        origin: "flutter",
        className: "flutter.Padding",
        simpleName: "Padding",
        bounds: leaf.bounds,
        state: leaf.state,
        actions: [],
        children: [root],
      };
    }
    snapshot = { screen: SAMPLE_TREE.screen, roots: [root] };
    const paths = resolveMusePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
    const run = async (...args: string[]) => {
      const result = await runCli(args, { paths, env });
      expect(result.exitCode, result.exitCode ? result.stdout : "").toBe(0);
      return result.stdout;
    };
    const text = await run("tree");
    expect(text).toContain(`Text @${depth} "底部"`);
    checkReport(text, await run("tree", "@1", "--format", "yaml"), depth);
    const found = JSON.parse(await run("find", "底部")).data;
    expect(found.matches).toMatchObject([{ ref: `@${depth}`, parent: `@${depth - 1}` }]);
    checkSnapshot(found, ["find", "底部"]);
    const full = JSON.parse(await run("tree", "@1", "--full", "--format", "json")).data;
    checkSnapshot(full, ["tree", "@1", "--full", "--format", "json"]);
    let node = full.tree[0];
    for (let id = 1; id < depth; id++) {
      if (node.id !== id || node.children.length !== 1) throw new Error(`Invalid node @${id}`);
      node = node.children[0];
    }
    expect(node).toEqual(leaf);
    const subtree = JSON.parse(await run("tree", `@${depth}`, "--format", "json")).data;
    expect(subtree.tree).toEqual([leaf]);
    expect(captures).toBe(5);
    Object.assign(leaf, { actions: ["invalid"] });
    const rejected = await runCli(["tree"], { paths, env });
    expect(JSON.parse(rejected.stdout).error.code).toBe("PROTOCOL_MISMATCH");
  });

  it("renders one frozen CLI snapshot as compact text with matching TXT/YAML/JSON downloads", async () => {
    const paths = resolveMusePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
    const text = await runCli(["tree"], { paths, env });
    expect(text.exitCode, text.stdout).toBe(0);
    expect(text.stdout).toContain('LinearLayout @4 click\n    TextView @5 "登录"');
    expect(text.stdout).not.toContain("FrameLayout @");
    const yaml = await runCli(["tree", "@1", "--format", "yaml"], { paths, env });
    expect(yaml.exitCode, yaml.stdout).toBe(0);
    expect(captures).toBe(2);
    checkReport(text.stdout, yaml.stdout, 5);
  });

  it("combines find filters and uses explicit targets before environment defaults", async () => {
    const paths = resolveMusePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const lockId: string = JSON.parse(lock.stdout).data.lockId;
    const env = { MUSE_DEVICE: "other", MUSE_APP: "other", MUSE_LOCK: "other" };
    const run = (...args: string[]) =>
      runCli(
        ["find", "-d", "emulator-5554", "-a", "com.example.demo:4242", "--lock", lockId, ...args],
        { paths, env },
      );
    for (const args of [
      ["--exact"],
      [""],
      ["--class="],
      ["--id", ""],
      ["--id", "A", "--id", "B"],
      ["--full"],
      ["a", "b"],
    ]) {
      const result = await run(...args);
      expect(result.exitCode, args.join(" ")).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        command: "find",
        error: { code: "INVALID_ARGS" },
      });
    }
    const matches = async (...args: string[]) => {
      const result = await run(...args);
      expect(result.exitCode, result.stdout).toBe(0);
      return JSON.parse(result.stdout).data.matches;
    };
    const filters = ["--id", "input_user", "--class", "android.widget.EditText"];
    const user = [{ ref: "@3", testId: "input_user", text: "alice" }];
    expect(await matches("--id", "input_user")).toMatchObject(user);
    expect(await matches("LIC", ...filters)).toMatchObject(user);
    expect(await matches("Alice", "--exact", ...filters)).toEqual([]);
    expect(await matches("alice", "--exact", ...filters)).toMatchObject(user);
    expect(await matches("alice", "--id", "different")).toEqual([]);
    expect(await matches("alice", "--class", "TextView")).toEqual([]);
  });

  it("locates the original reference without publishing another snapshot", async () => {
    const paths = resolveMusePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MUSE_LOCK: JSON.parse(lock.stdout).data.lockId, MUSE_APP: "other" };
    const run = (...args: string[]) =>
      runCli([...args, "-a", "com.example.demo:4242"], { paths, env });
    const found = await run("find", "--id", "input_user");
    const [{ ref }] = JSON.parse(found.stdout).data.matches;
    const result = await run("locate", ref);
    expect(result.exitCode, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      command: "locate",
      data: { ref, location: { kind: "unavailable", reason: "No source metadata" } },
    });
    const missing = await run("locate", "@999");
    expect(missing.exitCode).toBe(3);
    expect(JSON.parse(missing.stdout).error.code).toBe("NOT_FOUND");
    const snapshot = await run("tree", "--format", "json");
    expect(JSON.parse(snapshot.stdout).data.snapshotId).toBe("snap_02");
  });

  it("refreshes searches and folded subtrees without rewriting earlier full snapshots", async () => {
    const paths = resolveMusePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
    const run = async (...args: string[]) => {
      const result = await runCli(args, { paths, env });
      expect(result.exitCode, result.stdout).toBe(0);
      const view =
        args[0] === "tree" && args.includes("yaml")
          ? parseYaml(result.stdout)
          : JSON.parse(result.stdout).data;
      checkSnapshot(view, args);
      return view;
    };
    const compact = await run("tree", "--format", "yaml");
    const { snapshotId, snapshotPath } = compact;
    const saved = readFileSync(snapshotPath, "utf8");
    const full = JSON.parse(saved);
    expect(JSON.stringify(compact.tree)).not.toContain("FrameLayout @");
    const found = await run("find", "--class", "FrameLayout");
    expect(found.matches).toMatchObject([{ ref: "@2", parent: "@1" }]);
    const ref = found.matches[0].ref;
    const limited = await run("tree", ref, "--depth", "1", "--format", "json");
    expect(limited.tree[0].children).toBeUndefined();
    expect(limited.counters[ref].deeper).toBeGreaterThan(0);
    const expanded = await run("tree", ref, "--full", "--format", "json");
    expect(expanded.tree).toEqual(full.tree[0].children);
    for (const view of [found, limited, expanded]) {
      expect(view.snapshotId).not.toBe(snapshotId);
      expect(view.snapshotPath).not.toBe(snapshotPath);
    }
    expect(readFileSync(snapshotPath, "utf8")).toBe(saved);
    expect(captures).toBe(4);

    const rows = (tree: (string | Record<string, string>)[]) =>
      checkSnapshot({ snapshotId, snapshotPath, tree }, []);
    rows([{ 'DecorView @1 [label="blocked by @999"]': "Text @999" }]);
    expect(() => rows(["DecorView @999"])).toThrow("Unknown row");
    expect(() => rows(["DecorView @1", "DecorView @1"])).toThrow("Duplicate row");
    expect(() =>
      checkSnapshot({ ...found, matches: [{ ...found.matches[0], parent: "@4" }] }, []),
    ).toThrow();
    expect(() =>
      checkSnapshot({ ...found, matches: [{ ...found.matches[0], disabled: true }] }, []),
    ).toThrow();
    expect(() => checkSnapshot(limited, ["tree", ref, "--full"])).toThrow();
    checkSnapshot(limited, ["tree", ref, "--full", "--depth=1"]);
    checkSnapshot(compact, ["tree", "--app", "@999"]);
    const other = {
      snapshotId,
      snapshotPath,
      tree: [{ "LinearLayout @4 [click]": ["EditText @3"] }],
    };
    expect(() => checkSnapshot(other, ["tree", "@4"])).toThrow("Unknown row");
    expect(() =>
      checkSnapshot({ ...limited, tree: expanded.tree[0].children }, ["tree", "@3"]),
    ).toThrow();
    const [sibling, group] = expanded.tree[0].children;
    expect(() =>
      checkSnapshot({ ...limited, tree: [{ ...group, children: [sibling] }] }, ["tree", "@4"]),
    ).toThrow("Unknown node");
  });

  it("discovers devices and apps and releases a script lock in finally", async () => {
    const paths = daemon.paths;
    const script = `
      const { devices } = await muse.devices()
      const { lockId } = await muse.lock({ device: devices[0].id, ttl: "1h", note: "test" })
      try {
        const { apps } = await muse.apps({ device: devices[0].id })
        const { locks } = await muse.locks()
        return { app: apps[0].appId, lease: locks.find(item => item.lockId === lockId) }
      } finally {
        await muse.unlock({ lock: lockId })
      }
    `;
    const result = await runCli(["run", script], { paths, env: {} });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      data: { app: "com.example.demo", lease: { deviceId: "emulator-5554", note: "test" } },
    });
    const after = await runCli(["locks"], { paths, env: {} });
    expect(JSON.parse(after.stdout).data.locks).toEqual([]);
  });

  it("applies script, run and environment targets per command and keeps caught error data", async () => {
    const paths = daemon.paths;
    const env = { MUSE_DEVICE: "env", MUSE_LOCK: "old", MUSE_APP: "other" };
    const script = `
      const {lockId} = await muse.lock({ device: "emulator-5554", note: "held" })
      const errors = []
      try {
        await muse.lock({ device: "emulator-5554" })
      } catch (error) {
        errors.push({ code: error.code, message: error.message, data: error.data })
      }
      try {
        await muse.unlock({ lock: lockId })
      } catch (error) {
        errors.push({ code: error.code, message: error.message })
      }
      const result = await muse.unlock({ lock: lockId, device: "emulator-5554" })
      return { errors, result }
    `;
    const result = await runCli(["run", "--device", "global", "--app", "missing", script], {
      paths,
      env,
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      data: {
        errors: [
          {
            code: "DEVICE_BUSY",
            message: expect.stringContaining("already locked"),
            data: { note: "held" },
          },
          { code: "INVALID_ARGS", message: expect.stringContaining("--device global conflicts") },
        ],
        result: { released: true, deviceId: "emulator-5554" },
      },
    });
    const lock = await runCli(["run", "return await muse.lock()"], {
      paths,
      env: { ...env, MUSE_DEVICE: "emulator-5554" },
    });
    const lockId = JSON.parse(lock.stdout).data.lockId;
    const unlocked = await runCli(
      ["run", "-d", "emulator-5554", "-l", lockId, "return await muse.unlock()"],
      { paths, env },
    );
    expect(JSON.parse(unlocked.stdout)).toMatchObject({
      ok: true,
      data: { released: true, lockId },
    });
  });

  it("waits for an unawaited script command before reporting success", async () => {
    const options = { paths: daemon.paths, env: {} };
    const result = await runCli(["run", 'muse.lock({note: "pending"}); return 7'], options);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, data: 7 });
    const after = await runCli(["locks"], options);
    expect(JSON.parse(after.stdout).data.locks).toMatchObject([{ note: "pending" }]);
  });

  it("reports an unhandled script rejection with its original location, code and progress", async () => {
    const script = 'await muse.lock({note: "first"})\nmuse.lock()\nreturn 9';
    const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: {
        code: "DEVICE_BUSY",
        data: {
          source: "<inline>",
          line: 2,
          note: "first",
          commands: [
            {
              command: "lock",
              status: "succeeded",
              data: { lockId: expect.stringMatching(/^lock_/) },
            },
            { command: "lock", status: "failed", code: "DEVICE_BUSY", data: { note: "first" } },
          ],
        },
      },
    });
  });

  it("retains completed and pending script commands across an abrupt worker exit", async () => {
    const options = { paths: daemon.paths, env: {} };
    const script = "await muse.lock(); muse.apps(); process.exit(1)";
    const result = await runCli(["run", script], options);
    const held = JSON.parse((await runCli(["locks"], options)).stdout).data.locks;
    expect(held).toHaveLength(1);
    expect(JSON.parse(result.stdout).error.data).toMatchObject({
      exitCode: 1,
      commands: [
        { command: "lock", status: "succeeded", data: { lockId: held[0].lockId } },
        { command: "apps", status: "pending" },
      ],
    });
  });

  it("waits for a script command started in a previous command's promise continuation", async () => {
    const result = await runCli(
      [
        "run",
        `
      muse.devices().then(async () => {
        await Promise.resolve()
        await muse.unlock()
      })
      return true
    `,
      ],
      { paths: daemon.paths, env: {} },
    );
    expect(result.exitCode).toBe(4);
    expect(JSON.parse(result.stdout).error.data.commands).toEqual([
      { command: "devices", status: "succeeded" },
      { command: "unlock", status: "failed", code: "LOCK_REQUIRED" },
    ]);
  });

  it("rejects invalid script lock options before a lock can be granted", async () => {
    const result = await runCli(
      [
        "run",
        `
      const errors = []
      for (const options of [false, null, [], {ttl: "0s"}, {device: 12}, {app: "other"}]) {
        try {
          await muse.lock(options)
        } catch (error) {
          errors.push(error.code)
        }
      }
      return { errors, ...await muse.locks() }
    `,
      ],
      { paths: daemon.paths, env: {} },
    );
    expect(JSON.parse(result.stdout).data).toEqual({
      errors: Array(6).fill("INVALID_ARGS"),
      locks: [],
    });
  });

  it("scopes device locks independently of the application and overrides environment targets", async () => {
    const paths = resolveMusePaths(tmpHome);
    const env = { MUSE_APP: "other.app", MUSE_LOCK: "old", MUSE_DEVICE: "other-device" };
    const run = (args: string[]) => runCli(args, { paths, env });
    const device = "emulator-5554";
    const apps = await run(["apps", "-d", device]);
    expect(JSON.parse(apps.stdout).data.apps).toMatchObject([
      { deviceId: device, pid: 4242, foreground: true },
    ]);

    const acquisition = await run(["lock", "-d", device]);
    const lease = JSON.parse(acquisition.stdout).data;
    expect(lease).toMatchObject({ deviceId: device, note: "", expiresIn: "10m" });
    const held = JSON.parse((await run(["devices"])).stdout).data.devices[0].lock;
    expect(held.lockId).toBe(lease.lockId);
    expect((await run(["unlock", "--lock", lease.lockId])).exitCode).toBe(2);
    expect((await run(["unlock", "-d", device])).exitCode).toBe(4);
    const release = await run(["unlock", "--lock", lease.lockId, "-d", device]);
    expect(JSON.parse(release.stdout).data).toEqual({
      released: true,
      lockId: lease.lockId,
      deviceId: device,
    });

    const second = await run(["lock", "-d", device, "--note", "demo", "--ttl", "1h"]);
    const next = JSON.parse(second.stdout).data;
    expect(next).toMatchObject({ note: "demo", expiresIn: "1h" });
    const force = await runCli(["unlock", "--force"], {
      paths,
      env: { MUSE_LOCK: "old", MUSE_APP: "other.app" },
    });
    expect(JSON.parse(force.stdout).data).toEqual({
      released: true,
      deviceId: device,
      lockId: next.lockId,
    });
    expect(JSON.parse((await run(["locks"])).stdout).data.locks).toEqual([]);
  });

  it("executes devices -> lock -> apps -> tree (yaml/json/subtree) -> unlock", async () => {
    const paths = resolveMusePaths(tmpHome);
    const run = (args: string[], env: Record<string, string | undefined> = {}) =>
      runCli(args, { paths, env });

    // 1. devices
    const devRes = await run(["devices"]);
    expect(devRes.exitCode).toBe(0);
    const devJson = JSON.parse(devRes.stdout);
    expect(devJson.ok).toBe(true);
    expect(devJson.data.devices[0].id).toBe("emulator-5554");

    // 2. tree without lock -> LOCK_REQUIRED (exit 4)
    const noLockRes = await run(["tree"]);
    expect(noLockRes.exitCode).toBe(4);
    expect(JSON.parse(noLockRes.stdout).error.code).toBe("LOCK_REQUIRED");

    // 3. lock
    const lockRes = await run(["lock", "--ttl", "5m", "--note", "agent-e2e"]);
    expect(lockRes.exitCode).toBe(0);
    const lockId = JSON.parse(lockRes.stdout).data.lockId as string;
    expect(lockId).toMatch(/^lock_/);

    // 4. duplicate lock -> DEVICE_BUSY (exit 4)
    const busyRes = await run(["lock", "--note", "agent-2"]);
    expect(busyRes.exitCode).toBe(4);
    const busyJson = JSON.parse(busyRes.stdout);
    expect(busyJson.error.code).toBe("DEVICE_BUSY");
    expect(busyJson.error.data.note).toBe("agent-e2e");

    // 5. apps
    const appsRes = await run(["apps"]);
    expect(appsRes.exitCode).toBe(0);
    expect(JSON.parse(appsRes.stdout).data.apps[0].target).toBe("emulator-5554/com.example.demo");

    const treeRes = await run(["tree", "--format", "yaml"], { MUSE_LOCK: lockId });
    expect(treeRes.exitCode).toBe(0);
    const parsedYaml = parseYaml(treeRes.stdout) as { snapshotId: string; tree: unknown[] };
    expect(parsedYaml.snapshotId).toBe("snap_01");
    expect(treeRes.stdout).toContain("DecorView @1 [+1 folded]:");
    expect(treeRes.stdout).toContain("LinearLayout @4 [click]:");
    expect(treeRes.stdout).toContain('TextView @5: "登录"');
    expect(treeRes.stdout).not.toContain("bounds");

    // 7. subtree + --full
    const subRes = await run(["tree", "@4", "--full", "--format", "yaml", "--lock", lockId]);
    expect(subRes.exitCode).toBe(0);
    expect(subRes.stdout).toContain("snapshotId: snap_02");
    expect(subRes.stdout).toContain("LinearLayout @4 [click]:");

    const text = await run(["tree", "@4", "--format", "text", "--lock", lockId]);
    expect((await run(["tree", "@4", "--lock", lockId])).stdout.split("tree:")[1]).toEqual(
      text.stdout.split("tree:")[1],
    );
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain("snapshotId: snap_03");
    expect(text.stdout).toContain('tree:\nLinearLayout @4 click\n  TextView @5 "登录"\n');
    expect(captures).toBe(4);

    // 8. --format json
    const jsonRes = await run(["tree", "--format", "json"], { MUSE_LOCK: lockId });
    expect(jsonRes.exitCode).toBe(0);
    const treeJson = JSON.parse(jsonRes.stdout);
    expect(treeJson.ok).toBe(true);
    expect(treeJson.command).toBe("tree");
    expect(treeJson.data.snapshotId).toBe("snap_05");
    expect(treeJson.data.tree[0].bounds.width).toBe(1080);
    expect(treeJson.data.tree[0].id).toBe(1);
    const refreshed = await run(["tree", "@4"], { MUSE_LOCK: lockId });
    expect(refreshed.exitCode).toBe(0);
    expect(refreshed.stdout).toContain("LinearLayout @4 click");

    const findRes = await run(["find", "登录"], { MUSE_LOCK: lockId });
    expect(findRes.exitCode).toBe(0);
    expect(JSON.parse(findRes.stdout).data.matches).toEqual([
      { ref: "@5", className: "TextView", text: "登录", actions: [], parent: "@4" },
    ]);
    const byClass = JSON.parse(
      (await run(["find", "--class", "EditText"], { MUSE_LOCK: lockId })).stdout,
    );
    expect(byClass.data.matches.map((m: { ref: string }) => m.ref)).toEqual(["@3"]);
    expect((await run(["find"], { MUSE_LOCK: lockId })).exitCode).toBe(2);

    expect(captures).toBe(8);

    // 9. Missing node -> NOT_FOUND (exit 3), and mused keeps serving afterwards
    const missingRes = await run(["tree", "@999"], { MUSE_LOCK: lockId });
    expect(missingRes.exitCode).toBe(3);
    expect(JSON.parse(missingRes.stdout).error.code).toBe("NOT_FOUND");
    await new Promise((resolve) => setImmediate(resolve));
    expect((await run(["locks"])).exitCode).toBe(0);

    // 10. conflicting -d and --lock -> INVALID_ARGS (exit 2)
    const conflictRes = await run(["tree", "-d", "other-device", "--lock", lockId]);
    expect(conflictRes.exitCode).toBe(2);
    expect(JSON.parse(conflictRes.stdout).error.code).toBe("INVALID_ARGS");

    // 11. unlock
    const unlockRes = await run(["unlock"], { MUSE_LOCK: lockId });
    expect(unlockRes.exitCode).toBe(0);
    const locksRes = await run(["locks"]);
    expect(JSON.parse(locksRes.stdout).data.locks).toEqual([]);
  });

  it("refuses to start a second mused on a live socket", async () => {
    const second = new MusedServer({ paths: resolveMusePaths(tmpHome) });
    await expect(second.start()).rejects.toThrow(/already listening/);
    const res = await runCli(["locks"], { paths: resolveMusePaths(tmpHome), env: {} });
    expect(res.exitCode).toBe(0);
  });
});

it("documents the four device keys and rejects invalid arguments before dispatch", async () => {
  const help = await runCli(["key", "--help"], { env: {} });
  expect(help.exitCode).toBe(0);
  const commands: string[] = JSON.parse(help.stdout).data.commands;
  expect(commands.filter((line) => line.startsWith("key "))).toEqual([
    "key <HOME|BACK|ENTER|DELETE> (BACK Android only, DELETE is backspace; iOS simulator requires Indigo) [--format text|json]",
  ]);
  for (const args of [
    [],
    ["DEL"],
    ["home"],
    ["ENTER", "@1"],
    ["HOME", "1,2"],
    ["BACK", "HOME"],
    ["DELETE", "--duration", "1"],
    ["DELETE", "--interval", "1"],
    ["ENTER", "--app", "demo", "-a", "other"],
    ["HOME", "--id", "a"],
  ]) {
    const result = await runCli(["key", ...args], { env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "key",
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
});

it("rejects replies that belong to a different request on the daemon socket", async () => {
  const paths = {
    ...resolveMusePaths(tmpdir()),
    socketPath: join(tmpdir(), `muse-${process.pid}.sock`),
  };
  const snapshot = { snapshotId: "snap_01", snapshotPath: "tree.json" };
  const sent = { deviceId: "dev", via: "adb", delivery: "sent" };
  const point = { x: 1, y: 2 };
  const hello = { protocol: PROTOCOL_VERSION, daemonVersion: "0.1.0" };
  let reply: JsonValue = null;
  let handshake: protocol.CliHelloResult = hello;
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onRequest(({ method }) => (method === DaemonMethod.CLI_HELLO ? handshake : reply));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(paths.socketPath, resolve);
  });
  try {
    const cases: [string[], JsonValue][] = [
      [["tree"], { ...snapshot, yaml: "tree: []" }],
      [["tree", "--format", "json"], { ...snapshot, yaml: "tree: []" }],
      [["tree", "--format", "yaml"], { ...snapshot, text: "tree" }],
      [["eval", "@2", "self"], { target: "@3", thread: "main", value: null }],
      [["eval", "--thread", "worker", "1"], { thread: "main", value: 1 }],
      [["eval", "1"], { thread: "worker" }],
      [["key", "ENTER"], { ...sent, key: "HOME" }],
      [["tap", "@2"], { ...sent, point, target: "@3" }],
      [["drag", "1,2", "@3"], { ...sent, point, end: { x: 3, y: 4 }, endTarget: "@4" }],
      [["drag", "@2", "@3"], { ...sent, point, end: { x: 3, y: 4 }, target: "@2" }],
      [["drag", "1,2", "down"], { ...sent, point }],
      [["swipe", "down"], { ...sent, point }],
      [["longpress", "1,2"], { ...sent, point, end: { x: 1, y: 4 } }],
    ];
    for (const [args, result] of cases) {
      reply = result;
      const response = await runCli(args, { paths, env: {} });
      expect(response.exitCode, args.join(" ")).toBe(6);
      expect(JSON.parse(response.stdout)).toMatchObject({
        ok: false,
        error: { code: "PROTOCOL_MISMATCH" },
      });
    }
    handshake = { ...hello, protocol: PROTOCOL_VERSION + 1 };
    reply = { apps: [] };
    const response = await runCli(["apps"], { paths, env: {} });
    expect(response.exitCode).toBe(6);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
