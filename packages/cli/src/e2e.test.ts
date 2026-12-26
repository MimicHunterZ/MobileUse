import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { type AddressInfo, createConnection, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import {
  type DeviceDiscoveryBackend,
  MobileUseDaemonServer,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon";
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

describe("mobileuse CLI + mobileuse-daemon + fake Android SDK end-to-end", () => {
  let captures = 0;
  let snapshot: UiGetTreeResult;
  let tmpHome: string;
  let publishDevices: (...ids: string[]) => void;
  let beforeReply: ((rpc: RpcConnection, method: string) => Promise<void>) | undefined;
  const sdkServers = new Map<number, Server>();
  let daemon: MobileUseDaemonServer;
  let stopped: Promise<void>;
  const sdkConnections: RpcConnection[] = [];

  let sdkProtocol: number;
  async function startSdk(pid: number) {
    const server = createServer((socket) => {
      const rpc = new RpcConnection(socket);
      sdkConnections.push(rpc);

      rpc.onRequest(async (req) => {
        await beforeReply?.(rpc, req.method);
        if (req.method === SdkMethod.UI_GET_TREE) {
          expect(req.params).toMatchObject({ includeHidden: true });
          captures++;
          return snapshot as unknown as JsonValue;
        }
        if (req.method === SdkMethod.UI_LOCATE) {
          if (
            protocol.checkSchema(protocol.UiLocateParamsSchema, req.params) &&
            req.params.localId === 6
          )
            return { kind: "xml", resolution: "live", resource: "layout/login" };
          return { kind: "unavailable", reason: "No source metadata" };
        }
        throw new RpcProtocolError("UNSUPPORTED", `Unsupported method ${req.method}`);
      });

      rpc.sendEvent(SdkMethod.SESSION_HELLO, {
        protocol: pid === 4242 ? sdkProtocol : PROTOCOL_VERSION,
        sdk: { version: "0.1.0", platform: "android" },
        app: { id: "com.example.demo", name: "Demo", version: "1.0.0", pid },
        device: { osVersion: "15", model: "Pixel 8", simulatorUdid: null },
        screen: SAMPLE_TREE.screen,
        foreground: true,
        modules: [{ name: "ui", version: 1, methods: ["getTree", protocol.SdkModule.UI.LOCATE] }],
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    sdkServers.set(pid, server);
  }

  beforeEach(async () => {
    captures = 0;
    snapshot = SAMPLE_TREE;
    tmpHome = mkdtempSync(join(tmpdir(), "mobileuse-e2e-"));

    beforeReply = undefined;
    sdkProtocol = PROTOCOL_VERSION;
    await startSdk(4242);
    const fakeBackend: DeviceDiscoveryBackend = {
      watchDevices(onDevices) {
        publishDevices = (...ids) =>
          onDevices(
            ids.map((id, i) => ({
              id,
              platform: "android",
              transportId: String(i + 1),
              model: "Pixel 8",
              osVersion: "15",
              state: "online",
            })),
          );
        queueMicrotask(() => publishDevices("emulator-5554"));
        return { close() {} };
      },
      async listAppSockets(deviceId) {
        return Array.from(sdkServers.keys(), (pid) => ({
          deviceId,
          socketName: `mobileuse_${pid}`,
          pid,
        }));
      },
      async openForward(_, socketName) {
        const server = sdkServers.get(Number(socketName.slice("mobileuse_".length)));
        assert(server);
        return {
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          async close() {},
        };
      },
      async drainForwards() {},
    };

    const paths = resolveMobileUsePaths(tmpHome);
    stopped = new Promise<void>((resolve) => {
      daemon = new MobileUseDaemonServer({ paths, backend: fakeBackend, onStopRequested: resolve });
    });
    await daemon.start();
  });

  afterEach(async () => {
    for (const c of sdkConnections.splice(0)) {
      c.close();
    }
    await daemon.stop();
    for (const server of sdkServers.values())
      await new Promise<void>((resolve) => server.close(() => resolve()));
    sdkServers.clear();
    rmSync(tmpHome, { recursive: true, force: true });
  });

  it.each([PROTOCOL_VERSION, PROTOCOL_VERSION + 1])(
    "rejects a device-only app selector with SDK protocol %i",
    async (version) => {
      sdkProtocol = version;
      const paths = resolveMobileUsePaths(tmpHome);
      const lock = await runCli(["lock"], { paths, env: {} });
      const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
      const requests: string[] = [];
      beforeReply = async (_, method) => {
        requests.push(method);
      };
      for (const command of [
        ["tree", "--format", "json"],
        ["eval", "1"],
      ]) {
        const result = await runCli([...command, "-a", "emulator-5554/"], { paths, env });
        expect(JSON.parse(result.stdout)).toMatchObject({
          ok: false,
          error: { code: "NOT_FOUND" },
        });
      }
      const fromEnv = await runCli(["tree", "--format", "json"], {
        paths,
        env: { ...env, MOBILEUSE_APP: "emulator-5554/" },
      });
      expect(JSON.parse(fromEnv.stdout).error.code).toBe("NOT_FOUND");
      expect(requests).toEqual([]);
    },
  );

  it("reports incompatible SDKs per scan and keeps compatible targets usable", async () => {
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
    const run = (...args: string[]) => runCli(args, { paths, env });
    sdkProtocol = PROTOCOL_VERSION + 1;
    const mismatch = {
      appId: "com.example.demo",
      pid: 4242,
      deviceId: "emulator-5554",
      sdkProtocol,
      mobileuseDaemonProtocol: PROTOCOL_VERSION,
      message: expect.stringContaining(
        `SDK protocol ${sdkProtocol} is incompatible with mobileuse-daemon protocol ${PROTOCOL_VERSION}`,
      ),
    };
    for (const cmd of ["apps", "tree"]) {
      const result = await run(cmd);
      expect(result.exitCode).toBe(6);
      expect(JSON.parse(result.stdout).error).toMatchObject({
        code: "PROTOCOL_MISMATCH",
        message: expect.stringMatching(
          /SDK is outdated.*rebuild.*mobileuse-daemon is outdated.*restart/,
        ),
        data: { protocolMismatches: [mismatch] },
      });
    }
    await startSdk(4243);
    expect(JSON.parse((await run("apps")).stdout).data).toMatchObject({
      apps: [{ pid: 4243 }],
      protocolMismatches: [mismatch],
    });
    const tree = (target: string) => run("tree", "-a", target);
    expect((await tree("emulator-5554/com.example.demo:4242")).exitCode).toBe(6);
    expect(JSON.parse((await tree("other")).stdout).error.code).toBe("NOT_FOUND");
    expect((await tree("com.example.demo:4243")).exitCode).toBe(0);
    sdkProtocol = PROTOCOL_VERSION;
    const recovered = JSON.parse((await run("apps")).stdout).data;
    expect(recovered.apps).toHaveLength(2);
    expect(recovered.protocolMismatches).toBeUndefined();
  });

  it("returns promptly when the Android backend cannot open a device log stream", async () => {
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId, MOBILEUSE_HOME: tmpHome };
    const result = await runCli(["logs", "--scope", "system", "--wait", "5s"], { paths, env });
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      data: {
        state: "unavailable",
        sources: [{ reason: "No platform log stream for this device" }],
      },
    });
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, "bin.ts"), "logs", "--scope", "all", "--follow"],
      { env, timeout: 5000, killSignal: "SIGKILL" },
    );
    const closed = once(child, "close");
    const pages = [];
    for await (const line of createInterface({ input: child.stdout })) pages.push(JSON.parse(line));
    expect((await closed)[0]).toBe(0);
    expect(pages).toMatchObject([{ ok: true, data: { state: "unavailable", entries: [] } }]);
  });

  it("keeps existing log cursors valid when clearing cannot establish a history boundary", async () => {
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId, MOBILEUSE_APP: "another" };
    async function query(...args: string[]) {
      const result = await runCli(args, { paths, env });
      expect(result.exitCode, result.stdout).toBe(0);
      return JSON.parse(result.stdout).data;
    }
    const system = await query("logs", "--scope", "system");
    expect(system.sources).toMatchObject([
      { source: "system", state: "unavailable", lastSequence: 0 },
    ]);
    const marked = await query("logs", "--mark", "--app", "com.example.demo");
    expect(marked.state).toBe("unavailable");
    const history = await query("logs", "--after", marked.endCursor);
    expect(history.sources).toMatchObject([{ source: "app", appId: "com.example.demo" }]);
    const all = await query("logs", "--scope", "all");
    expect(all.sources).toMatchObject([
      { source: "system" },
      { source: "app", state: "unavailable" },
      { source: "app", appId: "com.example.demo" },
    ]);
    const script = await query(
      "run",
      'return await mobileuse.logs({ scope: "all" })',
      "--app",
      "other",
    );
    expect(script.sources).toEqual(all.sources);
    const failed = await runCli(["logs", "--clear"], { paths, env });
    expect(JSON.parse(failed.stdout)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED" } });
    const preserved = await query("logs", "--after", marked.endCursor);
    expect(preserved.sources).toEqual(history.sources);
    await query("unlock");
    const replacement = await query("lock");
    const changed = await runCli(
      ["logs", "--lock", replacement.lockId, "--after", marked.endCursor],
      { paths, env },
    );
    expect(JSON.parse(changed.stdout).error).toMatchObject({
      code: "STALE_REF",
      data: { reason: "lock_changed" },
    });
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
      const initial = await request(
        DaemonMethod.LOGS,
        protocol.LogsParamsSchema,
        { lock, scope: "system" },
        protocol.LogsResultSchema,
      );
      expect(initial).toMatchObject({ state: "unavailable", entries: [], hasMore: false });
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
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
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
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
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
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const lockId: string = JSON.parse(lock.stdout).data.lockId;
    const env = { MOBILEUSE_DEVICE: "other", MOBILEUSE_APP: "other", MOBILEUSE_LOCK: "other" };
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

  describe("script snapshot", () => {
    it("searches folded, hidden and offscreen nodes synchronously in a single capture", async () => {
      snapshot = structuredClone(SAMPLE_TREE);
      const children = snapshot.roots[0]?.children?.[0]?.children;
      const field = children?.[0];
      const label = children?.[1]?.children?.[0];
      assert(field && label);
      field.visibility = { kind: "hidden" };
      field.value = "Login account";
      label.visibility = { kind: "offscreen", direction: "below" };
      label.label = "Login button";
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const s = await mobileuse.tree({ lock })
        const folded = s.find({ className: "FrameLayout" })
        const hidden = s.find({ className: "android.widget.EditText", testId: "input_user", text: "用户名", exact: true })
        const both = s.find({ text: "LOGIN" })
        return { s, folded, hidden, both }
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(result.exitCode, result.stdout).toBe(0);
      const { s, folded, hidden, both } = JSON.parse(result.stdout).data;
      expect(s.snapshotId).toBe("snap_01");
      checkSnapshot(s, ["tree", "--full", "--format", "json"]);
      expect(folded).toMatchObject([{ ref: "@2", parent: "@1" }]);
      expect(hidden).toMatchObject([
        { ref: "@3", parent: "@2", text: "alice", visibility: "hidden" },
      ]);
      expect(both).toMatchObject([
        hidden[0],
        { ref: "@5", parent: "@4", visibility: "offscreen(below)" },
      ]);
      expect(captures).toBe(1);
    });

    it("resolves CLI references in the same session and scopes searches to the requested subtree", async () => {
      const paths = daemon.paths;
      const lease = await runCli(["lock"], { paths, env: {} });
      const env = { MOBILEUSE_LOCK: JSON.parse(lease.stdout).data.lockId };
      const group = await runCli(["find", "--class", "LinearLayout"], { paths, env });
      const [{ ref }] = JSON.parse(group.stdout).data.matches;
      const script = `
        const s = await mobileuse.tree({ref:"${ref}"})
        const missing = await mobileuse.tree({ref:"@999"}).catch(e => e.code)
        return { s, missing, text: s.find({text:"登录"}), outside: s.find({testId:"input_user"}) }
      `;
      const result = await runCli(["run", script], { paths, env });
      expect(result.exitCode, result.stdout).toBe(0);
      const { s, missing, text, outside } = JSON.parse(result.stdout).data;
      checkSnapshot(s, ["tree", ref, "--full", "--format", "json"]);
      expect(missing).toBe("NOT_FOUND");
      expect(outside).toEqual([]);
      expect(text).toMatchObject([{ ref: "@5", parent: ref }]);
      const located = await runCli(["locate", text[0].ref], { paths, env });
      expect(JSON.parse(located.stdout).data.location).toMatchObject({
        kind: "xml",
        resource: "layout/login",
      });
      expect(captures).toBe(2);
    });

    it("rejects partial display options and invalid local filters without another capture", async () => {
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const s = await mobileuse.tree({ lock })
        for (const options of [{ depth: "1" }, { full: false }, { format: "yaml" }, { ref: "3" }]) {
          const code = await mobileuse.tree({ ...options, lock }).catch(e => e.code)
          if (code !== "INVALID_ARGS") return options
        }
        for (const query of [{}, { text: "" }, { exact: 1 }, { lock, text: "alice" }]) {
          try {
            s.find(query)
            return query
          } catch (e) {
            if (e.code !== "INVALID_ARGS") throw e
          }
        }
        try {
          return s.find({ text: "alice" }, { lock })
        } catch (e) {
          if (e.code !== "INVALID_ARGS") throw e
        }
        return s.find({ text: "Alice", exact: true })
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(result.exitCode, result.stdout).toBe(0);
      expect(JSON.parse(result.stdout).data).toEqual([]);
      expect(captures).toBe(1);
    });
  });

  describe("script queries", () => {
    it("searches a fresh full snapshot on every call with the CLI filters", async () => {
      snapshot = structuredClone(SAMPLE_TREE);
      const field = snapshot.roots[0]?.children?.[0]?.children?.[0];
      assert(field);
      field.visibility = { kind: "hidden" };
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const criteria = { lock, className: "EditText", testId: "input_user", exact: true }
        const user = await mobileuse.find({ ...criteria, text: "用户名" })
        const missing = await mobileuse.find({ ...criteria, text: "Alice" })
        return { user, missing }
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(result.exitCode, result.stdout).toBe(0);
      const { user, missing } = JSON.parse(result.stdout).data;
      expect(user).toMatchObject({
        snapshotId: "snap_01",
        matches: [{ ref: "@3", parent: "@2", visibility: "hidden", text: "alice" }],
      });
      expect(missing).toMatchObject({ snapshotId: "snap_02", matches: [] });
      checkSnapshot(user, [
        "find",
        "用户名",
        "--class",
        "EditText",
        "--id",
        "input_user",
        "--exact",
      ]);
      expect(captures).toBe(2);
    });

    it("rejects invalid and conflicting search filters before capture", async () => {
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const codes = []
        for (const criteria of [
          { exact: true }, { text: "" }, { className: "" }, { testId: "" },
          { text: 1 }, { className: "EditText", exact: "true" },
          { testId: "other", id: "input_user" }, { className: "TextView", class: "EditText" }
        ]) {
          try {
            await mobileuse.find({ ...criteria, lock })
          } catch (error) {
            codes.push(error.code)
          }
        }
        return codes
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(JSON.parse(result.stdout).data).toEqual(Array(8).fill("INVALID_ARGS"));
      expect(captures).toBe(0);
    });

    it("locates the original match and reports unavailable evidence without a new capture", async () => {
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const { matches: [label] } = await mobileuse.find({ text: "登录", lock })
        const { matches: [user] } = await mobileuse.find({ testId: "input_user", lock })
        return [
          await mobileuse.locate(label.ref, { lock }),
          await mobileuse.locate(user.ref, { lock })
        ]
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(result.exitCode, result.stdout).toBe(0);
      expect(JSON.parse(result.stdout).data).toEqual([
        { ref: "@5", location: { kind: "xml", resolution: "live", resource: "layout/login" } },
        { ref: "@3", location: { kind: "unavailable", reason: "No source metadata" } },
      ]);
      expect(captures).toBe(2);
    });

    it("requires locate to receive one reference string", async () => {
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const { matches: [{ ref }] } = await mobileuse.find({ text: "登录", lock })
        for (const invalid of [null, [ref], "@0", "@9007199254740992"]) {
          try {
            await mobileuse.locate(invalid, { lock })
            throw new Error("Unexpected success")
          } catch (error) {
            if (error.code !== "INVALID_ARGS") throw error
          }
        }
        return ref
      `;
      const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
      expect(result.exitCode, result.stdout).toBe(0);
    });

    it("honours target precedence and can recover from conflicts and stale process refs", async () => {
      await startSdk(4243);
      const paths = daemon.paths;
      const lock = await runCli(["lock"], { paths, env: {} });
      const lockId = JSON.parse(lock.stdout).data.lockId;
      const env = { MOBILEUSE_DEVICE: "other", MOBILEUSE_APP: "other", MOBILEUSE_LOCK: "other" };
      const script = `
        const target = { device: "emulator-5554", app: "com.example.demo:4242", lock: "${lockId}" }
        const { matches: [{ ref }] } = await mobileuse.find({ ...target, text: "登录" })
        const conflict = await mobileuse.find({ text: "登录", lock: target.lock }).catch(e => e.code)
        const ambiguous = await mobileuse.find({ ...target, app: "com.example.demo", text: "登录" }).catch(e => e.code)
        const stale = await mobileuse.locate(ref, { ...target, app: "com.example.demo:4243" })
          .catch(e => [e.code, e.data.ref])
        const located = await mobileuse.locate(ref, target)
        return { conflict, ambiguous, stale, located }
      `;
      const result = await runCli(["run", "-d", "wrong", "-a", "wrong", "-l", "wrong", script], {
        paths,
        env,
      });
      expect(JSON.parse(result.stdout)).toMatchObject({
        ok: true,
        data: {
          conflict: "INVALID_ARGS",
          ambiguous: "AMBIGUOUS",
          stale: ["STALE_REF", "@5"],
          located: { ref: "@5", location: { kind: "xml" } },
        },
      });
      const inherited = await runCli(
        [
          "run",
          "-d",
          "emulator-5554",
          "-a",
          "com.example.demo:4242",
          "-l",
          lockId,
          'return await mobileuse.find({ text: "登录" })',
        ],
        { paths, env },
      );
      expect(JSON.parse(inherited.stdout).data).toMatchObject({
        snapshotId: "snap_02",
        matches: [{ ref: "@5" }],
      });
    });

    it("serializes find and locate on one device while another lock can query concurrently", async () => {
      publishDevices("emulator-5554", "emulator-5556");
      const options = { paths: daemon.paths, env: {} };
      const locked = await runCli(["lock", "-d", "emulator-5554"], options);
      const lock = JSON.parse(locked.stdout).data.lockId;
      const found = await runCli(["find", "-l", lock, "登录"], options);
      const [{ ref }] = JSON.parse(found.stdout).data.matches;
      const first = sdkConnections[0];
      const events: string[] = [];
      const both = Promise.withResolvers<void>();
      beforeReply = async (rpc, method) => {
        const device = rpc === first ? "first" : "second";
        if (method === SdkMethod.UI_LOCATE) {
          events.push(`${device} locate`);
          return;
        }
        events.push(`${device} start`);
        if (events.includes("first start") && events.includes("second start")) both.resolve();
        await both.promise;
        events.push(`${device} end`);
      };
      const script = `
        const { lockId: second } = await mobileuse.lock({ device: "emulator-5556" })
        return await Promise.all([
          mobileuse.find({ lock: "${lock}", text: "登录" }),
          mobileuse.locate("${ref}", { lock: "${lock}" }),
          mobileuse.find({ lock: second, text: "登录" })
        ])
      `;
      const result = await runCli(["run", "--timeout", "2s", script], options);
      expect(result.exitCode, result.stdout).toBe(0);
      expect(events.slice(0, 2).sort()).toEqual(["first start", "second start"]);
      expect(events.slice(2, 4).sort()).toEqual(["first end", "second end"]);
      expect(events[4]).toBe("first locate");
    });

    it("starts a new timeout for each query even when their total exceeds --timeout", async () => {
      beforeReply = () => delay(400);
      const script = `
        const { lockId: lock } = await mobileuse.lock()
        const { matches: [{ ref }] } = await mobileuse.find({ lock, text: "登录" })
        await mobileuse.locate(ref, { lock })
        return (await mobileuse.find({ lock, text: "登录" })).snapshotId
      `;
      const result = await runCli(["run", "--timeout", "1s", script], {
        paths: daemon.paths,
        env: {},
      });
      expect(result.exitCode, result.stdout).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ data: "snap_02" });
    });
  });

  it("locates the original reference without publishing another snapshot", async () => {
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId, MOBILEUSE_APP: "other" };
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
    const paths = resolveMobileUsePaths(tmpHome);
    const lock = await runCli(["lock"], { paths, env: {} });
    const env = { MOBILEUSE_LOCK: JSON.parse(lock.stdout).data.lockId };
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
      const { devices } = await mobileuse.devices()
      const { lockId } = await mobileuse.lock({ device: devices[0].id, ttl: "1h", note: "test" })
      try {
        const { apps } = await mobileuse.apps({ device: devices[0].id })
        const { locks } = await mobileuse.locks()
        return { app: apps[0].appId, lease: locks.find(item => item.lockId === lockId) }
      } finally {
        await mobileuse.unlock({ lock: lockId })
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
    const env = { MOBILEUSE_DEVICE: "env", MOBILEUSE_LOCK: "old", MOBILEUSE_APP: "other" };
    const script = `
      const {lockId} = await mobileuse.lock({ device: "emulator-5554", note: "held" })
      const errors = []
      try {
        await mobileuse.lock({ device: "emulator-5554" })
      } catch (error) {
        errors.push({ code: error.code, message: error.message, data: error.data })
      }
      try {
        await mobileuse.unlock({ lock: lockId })
      } catch (error) {
        errors.push({ code: error.code, message: error.message })
      }
      const result = await mobileuse.unlock({ lock: lockId, device: "emulator-5554" })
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
    const lock = await runCli(["run", "return await mobileuse.lock()"], {
      paths,
      env: { ...env, MOBILEUSE_DEVICE: "emulator-5554" },
    });
    const lockId = JSON.parse(lock.stdout).data.lockId;
    const unlocked = await runCli(
      ["run", "-d", "emulator-5554", "-l", lockId, "return await mobileuse.unlock()"],
      { paths, env },
    );
    expect(JSON.parse(unlocked.stdout)).toMatchObject({
      ok: true,
      data: { released: true, lockId },
    });
  });

  it("waits for an unawaited script command before reporting success", async () => {
    const options = { paths: daemon.paths, env: {} };
    const result = await runCli(["run", 'mobileuse.lock({note: "pending"}); return 7'], options);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, data: 7 });
    const after = await runCli(["locks"], options);
    expect(JSON.parse(after.stdout).data.locks).toMatchObject([{ note: "pending" }]);
  });

  it("reports an unhandled script rejection with its original location, code and progress", async () => {
    const script = 'await mobileuse.lock({note: "first"})\nmobileuse.lock()\nreturn 9';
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
    const script = "await mobileuse.lock(); mobileuse.apps(); process.exit(1)";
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

  it("reports a written tap as unknown when the worker exits before the reply", async () => {
    const script = `
      await mobileuse.locks()
      mobileuse.input.tap("@1")
      process.nextTick(() => process.exit(1))
    `;
    const result = await runCli(["run", script], { paths: daemon.paths, env: {} });
    expect(JSON.parse(result.stdout).error.data).toMatchObject({
      exitCode: 1,
      commands: [
        { command: "locks", status: "succeeded" },
        {
          command: "tap",
          status: "pending",
          data: { delivery: "unknown", release: "unknown" },
        },
      ],
    });
  });

  it("waits for a script command started in a previous command's promise continuation", async () => {
    const result = await runCli(
      [
        "run",
        `
      mobileuse.devices().then(async () => {
        await Promise.resolve()
        await mobileuse.unlock()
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
          await mobileuse.lock(options)
        } catch (error) {
          errors.push(error.code)
        }
      }
      return { errors, ...await mobileuse.locks() }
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
    const paths = resolveMobileUsePaths(tmpHome);
    const env = {
      MOBILEUSE_APP: "other.app",
      MOBILEUSE_LOCK: "old",
      MOBILEUSE_DEVICE: "other-device",
    };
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
      env: { MOBILEUSE_LOCK: "old", MOBILEUSE_APP: "other.app" },
    });
    expect(JSON.parse(force.stdout).data).toEqual({
      released: true,
      deviceId: device,
      lockId: next.lockId,
    });
    expect(JSON.parse((await run(["locks"])).stdout).data.locks).toEqual([]);
  });

  it("executes devices -> lock -> apps -> tree (yaml/json/subtree) -> unlock", async () => {
    const paths = resolveMobileUsePaths(tmpHome);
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

    const treeRes = await run(["tree", "--format", "yaml"], { MOBILEUSE_LOCK: lockId });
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
    const jsonRes = await run(["tree", "--format", "json"], { MOBILEUSE_LOCK: lockId });
    expect(jsonRes.exitCode).toBe(0);
    const treeJson = JSON.parse(jsonRes.stdout);
    expect(treeJson.ok).toBe(true);
    expect(treeJson.command).toBe("tree");
    expect(treeJson.data.snapshotId).toBe("snap_05");
    expect(treeJson.data.tree[0].bounds.width).toBe(1080);
    expect(treeJson.data.tree[0].id).toBe(1);
    const refreshed = await run(["tree", "@4"], { MOBILEUSE_LOCK: lockId });
    expect(refreshed.exitCode).toBe(0);
    expect(refreshed.stdout).toContain("LinearLayout @4 click");

    const findRes = await run(["find", "登录"], { MOBILEUSE_LOCK: lockId });
    expect(findRes.exitCode).toBe(0);
    expect(JSON.parse(findRes.stdout).data.matches).toEqual([
      { ref: "@5", className: "TextView", text: "登录", actions: [], parent: "@4" },
    ]);
    const byClass = JSON.parse(
      (await run(["find", "--class", "EditText"], { MOBILEUSE_LOCK: lockId })).stdout,
    );
    expect(byClass.data.matches.map((m: { ref: string }) => m.ref)).toEqual(["@3"]);
    expect((await run(["find"], { MOBILEUSE_LOCK: lockId })).exitCode).toBe(2);

    expect(captures).toBe(8);

    // 9. Missing node -> NOT_FOUND (exit 3), and mobileuse-daemon keeps serving afterwards
    const missingRes = await run(["tree", "@999"], { MOBILEUSE_LOCK: lockId });
    expect(missingRes.exitCode).toBe(3);
    expect(JSON.parse(missingRes.stdout).error.code).toBe("NOT_FOUND");
    await new Promise((resolve) => setImmediate(resolve));
    expect((await run(["locks"])).exitCode).toBe(0);

    // 10. conflicting -d and --lock -> INVALID_ARGS (exit 2)
    const conflictRes = await run(["tree", "-d", "other-device", "--lock", lockId]);
    expect(conflictRes.exitCode).toBe(2);
    expect(JSON.parse(conflictRes.stdout).error.code).toBe("INVALID_ARGS");

    // 11. unlock
    const unlockRes = await run(["unlock"], { MOBILEUSE_LOCK: lockId });
    expect(unlockRes.exitCode).toBe(0);
    const locksRes = await run(["locks"]);
    expect(JSON.parse(locksRes.stdout).data.locks).toEqual([]);
  });

  it("refuses to start a second mobileuse-daemon on a live socket", async () => {
    const second = new MobileUseDaemonServer({ paths: resolveMobileUsePaths(tmpHome) });
    await expect(second.start()).rejects.toThrow(/already listening/);
    const res = await runCli(["locks"], { paths: resolveMobileUsePaths(tmpHome), env: {} });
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
    ...resolveMobileUsePaths(tmpdir()),
    socketPath: join(tmpdir(), `mobileuse-${process.pid}.sock`),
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
