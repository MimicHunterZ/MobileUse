import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IOS_EVAL_WORKER_THREAD_NAME } from "@mimichunterz/mobileuse-protocol";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { observeSuspendedEval, relock } from "../shared/eval.ts";
import { runDirectory } from "../shared/run.ts";
import { measure } from "../shared/timing.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";
import { one, ref, walk } from "./nodes.ts";

// Each command attaches LLDB and compiles a new expression. A cold Swift
// module cache on a hosted Mac can take longer than an entire local test.
const evalTimeout = "90s";
const evalArgs = ["eval", "--timeout", evalTimeout];
let demoBundle: string;
let demoTracePath: string | undefined;
beforeAll(() => {
  demoBundle = install(device, "Demo").bundle;
  demoTracePath = undefined;
});

async function startEvalSession() {
  const bundle = demoBundle;
  const cli = createMobileUse();
  let pid: number | undefined;
  onTestFinished(() => {
    try {
      if (pid) sim("terminate", device, bundle);
    } catch {}
    cli.close();
  });
  // Keep device discovery out of the first simulator launch, as in fixture.run.
  const lockId = measure(runDirectory(), "acquire device", () => cli("lock", "-d", device).lockId);
  cli.env.MOBILEUSE_LOCK = lockId;
  pid = launch(device, bundle, ["-scenario", "eval"]);
  await waitApp(cli, device, bundle, pid);
  return { cli, bundle, pid, lockId };
}

function makeTrace(bundle: string) {
  const id = randomUUID();
  demoTracePath ??= join(sim("get_app_container", device, bundle, "data"), "tmp", "eval-trace.log");
  const tracePath = demoTracePath;
  return {
    write: `EvalInbox.shared.trace("${id}")`,
    count: () => {
      if (!existsSync(tracePath)) return 0;
      return readFileSync(tracePath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line === id).length;
    },
  };
}

async function attachExternalDebugger(pid: number) {
  const child = spawn(output("xcrun", "--find", "lldb-dap"), [], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.on("error", () => {});
  let buffer = Buffer.alloc(0);
  let seq = 1;
  const pending = new Map<
    number,
    { resolve: (body: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();
  const events = new Map<string, () => void>();
  const waitEvent = (name: string) =>
    new Promise<void>((resolve) => {
      events.set(name, resolve);
    });

  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const len = Number(
        /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString("ascii"))?.[1] ?? 0,
      );
      if (buffer.length < headerEnd + 4 + len) return;
      const msg = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + len).toString("utf8"));
      buffer = buffer.subarray(headerEnd + 4 + len);
      if (msg.type === "response") {
        const req = pending.get(msg.request_seq);
        if (!req) continue;
        pending.delete(msg.request_seq);
        if (msg.success) req.resolve(msg.body ?? {});
        else req.reject(new Error(msg.message ?? "DAP error"));
      } else if (msg.type === "event") {
        events.get(msg.event)?.();
      }
    }
  });

  const send = (command: string, args: Record<string, unknown>) => {
    const cur = seq++;
    const raw = JSON.stringify({ seq: cur, type: "request", command, arguments: args });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(raw, "utf8")}\r\n\r\n${raw}`);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      pending.set(cur, { resolve, reject });
    });
  };

  await send("initialize", {
    adapterID: "external",
    pathFormat: "path",
    linesStartAt1: true,
    columnsStartAt1: true,
  });
  const initialized = waitEvent("initialized");
  // Keep the app running while the other debugger owns the process so the
  // existing SDK connection can service heartbeats during the busy check.
  await Promise.all([
    send("attach", { pid, stopOnEntry: false }),
    initialized.then(() => send("configurationDone", {})),
  ]);

  return async () => {
    await send("disconnect", { terminateDebuggee: false, suspendDebuggee: false }).catch(() => {});
    child.stdin.end();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 1500);
      child.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };
}

it("evaluates on worker and main threads without snapshots, accesses internal/private Swift state, and preserves handles across captures", async () => {
  const { cli, bundle } = await startEvalSession();
  const targetFlags = ["-d", device, "-a", bundle];

  // Let the app run while Foundation bridges the heterogeneous result. The
  // synchronous file below still has to execute on the dedicated LLDB worker.
  const foundation = cli(
    ...evalArgs,
    ...targetFlags,
    "--thread",
    "main",
    `await Task.yield()
let cycle = NSMutableArray()
cycle.add(cycle)
let dict: [AnyHashable: Any] = [1: "one"]
return [
  "active": app.applicationState == .active,
  "app": Bundle.main.bundleIdentifier as Any,
  "nsBool": NSNumber(value: true),
  "nsOne": NSNumber(value: 1),
  "bigInt": Int64.max,
  "nan": Double.nan,
  "cycle": cycle,
  "pairs": dict
] as [String: Any]
`,
  );

  expect(foundation.thread).toBe("main");
  expect(foundation.value).toMatchObject({
    active: true,
    app: bundle,
    nsBool: true,
    nsOne: 1,
    bigInt: "9223372036854775807",
    nan: "NaN",
    pairs: [[1, "one"]],
  });
  expect(foundation.value.cycle[0].handle).toMatch(/^obj_[a-f0-9]{32}$/);

  const file = join(cli.home, "query.swift");
  writeFileSync(
    file,
    `/* Header /* nested */ */
import /* Foundation */ Foundation
return [self == nil, !Thread.isMainThread, Thread.current.name as Any] as [Any]
`,
  );
  expect(cli(...evalArgs, ...targetFlags, "--file", file)).toEqual({
    thread: "worker",
    value: [true, true, IOS_EVAL_WORKER_THREAD_NAME],
  });

  const artifacts = join(cli.home, "artifacts");
  expect(existsSync(artifacts) ? readdirSync(artifacts) : []).toEqual([]);

  const mainState = cli(
    ...evalArgs,
    ...targetFlags,
    "--thread",
    "main",
    `let inbox = EvalInbox.shared
let failedIds = inbox.messages.filter(\\.failed).map(\\.id)
let before = inbox.retryCount
inbox.retryCount = 5
return [
  "main": Thread.isMainThread,
  "failedIds": failedIds,
  "before": before,
  "after": EvalInbox.shared.currentRetries(),
  "firstStruct": inbox.messages[0],
  "inbox": inbox
] as [String: Any]`,
  );
  expect(mainState.thread).toBe("main");
  expect(mainState.value).toMatchObject({
    main: true,
    failedIds: [71, 89],
    before: 2,
    after: 5,
    firstStruct: {
      type: "Host.EvalMessage",
      description: expect.stringContaining("Synced"),
    },
  });
  const inboxHandle = mainState.value.inbox;
  expect(inboxHandle.handle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(inboxHandle.type).toBe("Host.EvalInbox");

  cli("tree", ...targetFlags);
  cli("tree", ...targetFlags);
  expect(
    cli(
      ...evalArgs,
      ...targetFlags,
      inboxHandle.handle,
      "[self === EvalInbox.shared, (self as? EvalInbox)?.currentRetries() as Any, self as Any]",
    ),
  ).toEqual({
    target: inboxHandle.handle,
    thread: "main",
    value: [true, 5, inboxHandle],
  });
}, 360_000);

it("awaits Swift methods on the main actor, preserves bindings, and runs async worker code", async () => {
  const { cli, bundle } = await startEvalSession();
  cli.env.MOBILEUSE_APP = bundle;
  const label = one<{ ref: string }>(cli("find", "Pending", "--exact").matches).ref;
  const write = makeTrace(bundle);
  const result = cli(
    ...evalArgs,
    label,
    `let inbox = EvalInbox.shared
let label = self as! UILabel
let before = Thread.isMainThread && label.text == "Pending"
label.text = "Retrying"
let first = try await inbox.retry()
let second = try await inbox.retry()
let after = Thread.isMainThread && label.text == "Retrying"
label.text = "Retries \\(second)"
${write.write}
return [before, after, app.applicationState == .active, first, second, inbox] as [Any]`,
  );
  const handle = result.value[5];
  expect(handle).toEqual({ type: "Host.EvalInbox", handle: expect.stringMatching(/^obj_/) });
  expect(result).toEqual({
    target: label,
    thread: "main",
    value: [true, true, true, 3, 4, handle],
  });
  expect(write.count()).toBe(1);
  expect(cli("find", "Retries 4", "--exact").matches).toMatchObject([{ ref: label }]);
  expect(cli(...evalArgs, handle.handle, "try await (self as! EvalInbox).retry()").value).toBe(5);
  expect(
    cli(...evalArgs, handle.handle, "--thread", "worker", "await Task.yield()\nreturn self"),
  ).toEqual({ target: handle.handle, thread: "worker", value: handle });
  expect(cli(...evalArgs, "await Task.yield()").value).toBeNull();
  expect(cli(...evalArgs, "await Task.yield()\nreturn !Thread.isMainThread").value).toBe(true);
  expect(cli(...evalArgs, "nil").value).toBeNull();
  expect(cli(...evalArgs, '"await"').value).toBe("await");
}, 360_000);

it("preserves async Swift nil, explicit Void returns, generic values, and multiple return paths", async () => {
  const { cli, bundle } = await startEvalSession();
  cli.env.MOBILEUSE_APP = bundle;
  const main = [...evalArgs, "--thread", "main"];
  expect(cli(...main, "await Task.yield()\nreturn nil").value).toBeNull();
  expect(cli(...main, "_ = try await EvalInbox.shared.retry()\nreturn").value).toBeNull();
  const code = `func load<T>(_ items: [T]) async -> T {
  await Task.yield()
  return items[0]
}
let inbox = EvalInbox.shared
if inbox.currentRetries() == 3 {
  return await load(inbox.messages)
}
return inbox.messages[1]`;
  expect(cli(...main, code).value).toEqual({
    type: "Host.EvalMessage",
    description: expect.stringContaining("Synced"),
  });
}, 360_000);

it("reports async Swift errors after a write and leaves compile failures unexecuted", async () => {
  const { cli, bundle } = await startEvalSession();
  cli.env.MOBILEUSE_APP = bundle;
  const write = makeTrace(bundle);
  const main = [...evalArgs, "--thread", "main"];
  expect(cli.error(2, ...main, `${write.write}\nawait missingFunctionCall()`)).toMatchObject({
    code: "COMPILE_ERROR",
    data: { execution: "not_started" },
  });
  expect(write.count()).toBe(0);
  const code = `struct RetryError: Error { let detail = "post-retry" }
_ = try await EvalInbox.shared.retry()
${write.write}
throw RetryError()`;
  expect(cli.error(1, ...main, code)).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: expect.stringContaining("post-retry"),
  });
  expect(write.count()).toBe(1);
  expect(cli(...main, "EvalInbox.shared.currentRetries()").value).toBe(3);
}, 360_000);

it("reports the original Swift error after task self-cancellation and accepts another eval", async () => {
  const { cli, bundle } = await startEvalSession();
  cli.env.MOBILEUSE_APP = bundle;
  const marker = makeTrace(bundle);
  const code = `struct RetryAborted: Error { let detail = "retry-aborted-after-cancel" }
await Task.yield()
${marker.write}
withUnsafeCurrentTask { task in task?.cancel() }
throw RetryAborted()`;
  const result = cli.raw(...evalArgs, "--thread", "main", code);
  expect(marker.count()).toBe(1);
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: expect.stringContaining("retry-aborted-after-cancel"),
  });
  expect(result.code).toBe(1);
  expect(cli(...evalArgs, "--thread", "main", "try await EvalInbox.shared.retry()").value).toBe(3);
}, 360_000);

it.each(["TIMEOUT", "LOCK_REQUIRED", "DISCONNECTED"])(
  "cancels a suspended Swift task on %s and accepts another eval",
  async (reason) => {
    const { cli, bundle } = await startEvalSession();
    cli.env.MOBILEUSE_APP = bundle;
    const started = makeTrace(bundle);
    const cancelled = makeTrace(bundle);
    const code = `${started.write}
do {
  try await Task.sleep(nanoseconds: 180_000_000_000)
} catch is CancellationError {
  ${cancelled.write}
}`;
    const timeout = reason === "TIMEOUT" ? "60s" : evalTimeout;
    const child = cli.start("eval", "--thread", "main", "--timeout", timeout, code);
    const pending = await observeSuspendedEval(child, () => started.count() === 1, 90_000);
    let next = cli;
    if (reason === "DISCONNECTED") {
      next = createMobileUse();
      onTestFinished(() => next.close());
      next.env.MOBILEUSE_APP = bundle;
      next.env.MOBILEUSE_LOCK = next("lock", "-d", device).lockId;
      next("apps", "-d", device);
    } else if (reason === "LOCK_REQUIRED") {
      relock(cli, device);
    }
    await pending.expectInterrupted(reason);
    await expect.poll(cancelled.count, { timeout: 5000 }).toBe(1);
    expect(next(...evalArgs, "--thread", "main", "try await EvalInbox.shared.retry()").value).toBe(
      3,
    );
  },
  360_000,
);

it("mutates a live UIView while keeping frozen snapshot files intact, preserves writes before thrown errors, and tracks detach/reattach", async () => {
  const { cli, bundle } = await startEvalSession();
  const targetFlags = ["-d", device, "-a", bundle];

  cli("tree", ...targetFlags, "--full", "--format", "json");
  const found = cli("find", ...targetFlags, "Pending", "--exact");
  const labelRef = one<{ ref: string }>(found.matches).ref;
  const savedBefore = readFileSync(found.snapshotPath);

  const receipt = makeTrace(bundle);
  const throwCode = `struct PostWriteError: Error { let detail = "after-label-mutation" }
(self as! UILabel).text = "Updated"
${receipt.write}
throw PostWriteError()`;
  expect(cli.error(1, ...evalArgs, ...targetFlags, labelRef, throwCode)).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: expect.stringContaining("after-label-mutation"),
  });
  expect(receipt.count()).toBe(1);
  expect(readFileSync(found.snapshotPath)).toEqual(savedBefore);

  const refreshedNode = cli("tree", ...targetFlags, labelRef, "--full", "--format", "json");
  expect(refreshedNode.tree[0]).toMatchObject({
    id: Number(labelRef.slice(1)),
    text: "Updated",
  });
  expect(cli("find", ...targetFlags, "Updated", "--exact").matches).toMatchObject([
    { ref: labelRef },
  ]);

  const detachTrace = makeTrace(bundle);
  const { handle: parentHandle } = cli(
    ...evalArgs,
    ...targetFlags,
    labelRef,
    `let view = self as! UIView
let container = view.superview!
let root = sequence(first: view.next, next: { $0?.next }).first { $0 is EvalRootController } as! EvalRootController
root.retainedView = view
view.removeFromSuperview()
return container`,
  ).value;

  expect(cli.error(3, "tree", ...targetFlags, labelRef, "--format", "json").code).toBe(
    "NOT_HITTABLE",
  );
  expect(cli.error(3, "locate", ...targetFlags, labelRef).code).toBe("NOT_HITTABLE");
  expect(cli.error(3, ...evalArgs, ...targetFlags, labelRef, detachTrace.write)).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });
  expect(detachTrace.count()).toBe(0);

  cli(
    ...evalArgs,
    ...targetFlags,
    parentHandle,
    `let container = self as! UIView
let root = sequence(first: container.next, next: { $0?.next }).first { $0 is EvalRootController } as! EvalRootController
if let view = root.retainedView {
  container.addSubview(view)
  root.retainedView = nil
}`,
  );
  expect(cli("find", ...targetFlags, "Updated", "--exact").matches).toMatchObject([
    { ref: labelRef },
  ]);
}, 360_000);

it("resolves UIViewController pages, UIAccessibilityElement nodes, and NodeAdapter children, rejects SwiftUI virtual nodes with UNSUPPORTED, and rejects collected objects with STALE_REF", async () => {
  const { cli, bundle } = await startEvalSession();
  const targetFlags = ["-d", device, "-a", bundle];

  const snapshot = cli("tree", ...targetFlags, "--full", "--format", "json");
  const nodes = walk(snapshot.tree);
  const pages = walk(snapshot.pages);

  const rootPage = one(pages.filter((p) => p.simpleName === "EvalRootController"));
  const detailPage = one(pages.filter((p) => p.simpleName === "EvalDetailController"));
  const badgeNode = one(nodes.filter((n) => n.testId === "vip_badge"));
  const tagNode = one(nodes.filter((n) => n.testId === "tag_vip"));
  const a11yNode = one(nodes.filter((n) => n.testId === "a11y_item" && n.origin === "a11y"));
  const virtualBtn = one(nodes.filter((n) => n.testId === "virtual_btn" && n.origin === "swiftui"));

  const virtualTrace = makeTrace(bundle);
  expect(
    cli.error(6, ...evalArgs, ...targetFlags, ref(virtualBtn), virtualTrace.write),
  ).toMatchObject({
    code: "UNSUPPORTED",
    data: { execution: "not_started" },
  });
  expect(virtualTrace.count()).toBe(0);

  expect(
    cli(
      ...evalArgs,
      ...targetFlags,
      ref(a11yNode),
      "(self as? UIAccessibilityElement)?.accessibilityLabel",
    ).value,
  ).toBe("A11y Action");

  expect(cli(...evalArgs, ...targetFlags, ref(tagNode), "(self as? EvalTag)?.label").value).toBe(
    "VIP",
  );
  cli(
    ...evalArgs,
    ...targetFlags,
    ref(badgeNode),
    `let badge = self as! EvalBadgeView
badge.retained = badge.tags.first
badge.tags.removeAll()`,
  );
  const removedTagTrace = makeTrace(bundle);
  expect(
    cli.error(3, ...evalArgs, ...targetFlags, ref(tagNode), removedTagTrace.write),
  ).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });
  expect(removedTagTrace.count()).toBe(0);

  expect(
    cli(...evalArgs, ...targetFlags, ref(detailPage), "self is EvalDetailController").value,
  ).toBe(true);
  cli(...evalArgs, ...targetFlags, ref(rootPage), "(self as! EvalRootController).detachDetail()");
  const pageTrace = makeTrace(bundle);
  expect(cli.error(3, ...evalArgs, ...targetFlags, ref(detailPage), pageTrace.write)).toMatchObject(
    {
      code: expect.stringMatching(/^(NOT_HITTABLE|STALE_REF)$/),
      data: { execution: "not_started" },
    },
  );
  expect(pageTrace.count()).toBe(0);

  const { handle: ephemeralHandle } = cli(
    ...evalArgs,
    ...targetFlags,
    "--thread",
    "main",
    'EvalTag(id: "temp", label: "ephemeral")',
  ).value;
  const staleTrace = makeTrace(bundle);
  expect(
    cli.error(3, ...evalArgs, ...targetFlags, ephemeralHandle, staleTrace.write),
  ).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(staleTrace.count()).toBe(0);
}, 360_000);

it("rejects compile errors, backgrounded apps, and concurrent debuggers without side effects, and recovers cleanly", async () => {
  const { cli, bundle, pid } = await startEvalSession();
  const targetFlags = ["-d", device, "-a", bundle];
  const labelRef = one<{ ref: string }>(
    cli("find", ...targetFlags, "Pending", "--exact").matches,
  ).ref;

  const compileTrace = makeTrace(bundle);
  expect(
    cli.error(
      2,
      ...evalArgs,
      ...targetFlags,
      "--thread",
      "main",
      `${compileTrace.write}\nmissingFunctionCall()`,
    ),
  ).toMatchObject({
    code: "COMPILE_ERROR",
    data: { execution: "not_started" },
    message: expect.stringMatching(/missingFunctionCall|error:/i),
  });
  expect(compileTrace.count()).toBe(0);

  const detachExternal = await attachExternalDebugger(pid);
  try {
    const busyTrace = makeTrace(bundle);
    expect(
      cli.error(4, ...evalArgs, ...targetFlags, "--thread", "main", busyTrace.write),
    ).toMatchObject({
      code: "DEVICE_BUSY",
      data: { execution: "not_started" },
    });
    expect(busyTrace.count()).toBe(0);
  } finally {
    await detachExternal();
  }
  expect(cli(...evalArgs, ...targetFlags, labelRef, "(self as! UILabel).text").value).toBe(
    "Pending",
  );

  expect(cli("key", "HOME", "-d", device).delivery).toBe("sent");
  await waitApp(cli as MobileUse, device, bundle, pid, false);

  const bgTrace = makeTrace(bundle);
  expect(
    cli.error(8, ...evalArgs, ...targetFlags, "--thread", "main", bgTrace.write),
  ).toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: { execution: "not_started" },
  });
  expect(bgTrace.count()).toBe(0);

  sim("launch", device, bundle);
  await waitApp(cli as MobileUse, device, bundle, pid, true);
  expect(cli(...evalArgs, ...targetFlags, labelRef, "(self as! UILabel).text").value).toBe(
    "Pending",
  );
}, 360_000);

it("mobileuse run binds Swift files to CLI references and reuses a script's object handle", async () => {
  const { cli, bundle } = await startEvalSession();
  cli.env.MOBILEUSE_APP = bundle;
  const target = cli("find", "Pending", "--exact").matches[0].ref;
  const file = join(cli.home, "update.swift");
  writeFileSync(
    file,
    'await Task.yield()\n(self as! UILabel).text = "Updated"\nreturn EvalInbox.shared',
  );
  const result = cli(
    "run",
    "--timeout",
    evalTimeout,
    `
    const inbox = await mobileuse.eval(${JSON.stringify({ target, file })})
    return await mobileuse.eval({
      runtime: "native", target: inbox.value.handle, thread: "main",
      code: "(self as? EvalInbox)?.currentRetries()"
    })
  `,
  );
  expect(result).toEqual({ target: expect.stringMatching(/^obj_/), thread: "main", value: 2 });
  expect(cli("find", "Updated", "--exact").matches).toMatchObject([{ ref: target }]);
}, 360_000);
