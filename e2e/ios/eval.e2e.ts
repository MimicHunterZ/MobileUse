import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { createMuse, type Muse } from "../shared/cli.ts";
import { dataFile, one, ref, walk } from "./fixture.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";

const evalArgs = ["eval", "--timeout", "30s"];

async function startEvalSession() {
  const { bundle } = install(device, "Demo");
  const pid = launch(device, bundle, ["-scenario", "eval"]);
  const cli = createMuse();
  const lockId = cli("lock", "-d", device).lockId;
  cli.env.MUSE_LOCK = lockId;
  let closed = false;
  onTestFinished(() => {
    if (closed) return;
    closed = true;
    try {
      sim("terminate", device, bundle);
    } catch {}
    cli.close();
  });
  await waitApp(cli, device, bundle, pid);
  return { cli, bundle, pid, lockId };
}

function makeTrace(bundle: string) {
  const id = randomUUID();
  const tracePath = dataFile(device, bundle, "eval-trace.log");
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
  const stopped = waitEvent("stopped");
  await Promise.all([
    send("attach", { pid, stopOnEntry: true }),
    initialized.then(() => send("configurationDone", {})),
    stopped,
  ]);
  const threadsBody = await send("threads", {});
  const firstThreadId = (threadsBody.threads as Array<{ id: number }> | undefined)?.[0]?.id ?? 1;
  await send("continue", { threadId: firstThreadId });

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

  const file = join(cli.home, "query.swift");
  writeFileSync(
    file,
    `/* Header /* nested */ */
import /* Foundation */ Foundation
let cycle = NSMutableArray()
cycle.add(cycle)
let dict: [AnyHashable: Any] = [1: "one"]
return [
  "app": Bundle.main.bundleIdentifier as Any,
  "activeState": app.applicationState == .active,
  "selfIsNil": self == nil,
  "worker": !Thread.isMainThread,
  "nsBool": NSNumber(value: true),
  "nsOne": NSNumber(value: 1),
  "bigInt": Int64.max,
  "nan": Double.nan,
  "cycle": cycle,
  "pairs": dict
] as [String: Any]
`,
  );

  const workerOut = cli(...evalArgs, ...targetFlags, "--file", file);
  expect(workerOut.thread).toBe("worker");
  expect(workerOut.value).toMatchObject({
    app: bundle,
    activeState: true,
    selfIsNil: true,
    worker: true,
    nsBool: true,
    nsOne: 1,
    bigInt: "9223372036854775807",
    nan: "NaN",
    pairs: [[1, "one"]],
  });
  expect(workerOut.value.cycle[0].handle).toMatch(/^obj_[a-f0-9]{32}$/);

  // Verify no snapshot files were created by unbound eval.
  const artifacts = join(cli.home, "artifacts");
  expect(existsSync(artifacts) ? readdirSync(artifacts) : []).toEqual([]);

  // Access pure Swift internal singleton, struct array, and file-private property on main thread.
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

  // Capture UI trees and verify obj_... handle remains valid across snapshots.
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
});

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

  // Detach the UILabel while retaining it on EvalRootController, verify NOT_HITTABLE, then reattach.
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
});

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

  // 1. SwiftUI virtual node must return UNSUPPORTED instead of the shared _UIHostingView.
  const virtualTrace = makeTrace(bundle);
  expect(
    cli.error(6, ...evalArgs, ...targetFlags, ref(virtualBtn), virtualTrace.write),
  ).toMatchObject({
    code: "UNSUPPORTED",
    data: { execution: "not_started" },
  });
  expect(virtualTrace.count()).toBe(0);

  // 2. Accessibility element node binds directly to the live UIAccessibilityElement.
  expect(
    cli(
      ...evalArgs,
      ...targetFlags,
      ref(a11yNode),
      "(self as? UIAccessibilityElement)?.accessibilityLabel",
    ).value,
  ).toBe("A11y Action");

  // 3. Adapter child node binds directly to the pure Swift EvalTag instance, and rejects after removal.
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

  // 4. Page ref binds to live UIViewController, and fails after removal from controller hierarchy.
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

  // 5. Ephemeral reference object collected by ARC returns STALE_REF.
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
});

it("rejects compile errors, backgrounded apps, and concurrent debuggers without side effects, and recovers cleanly", async () => {
  const { cli, bundle, pid } = await startEvalSession();
  const targetFlags = ["-d", device, "-a", bundle];
  const labelRef = one<{ ref: string }>(
    cli("find", ...targetFlags, "Pending", "--exact").matches,
  ).ref;

  // 1. Compile error fails before any target instruction runs.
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

  // 2. Concurrent external debugger holding pid returns DEVICE_BUSY (not_started), then recovers on detach.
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

  // 3. Backgrounding via HOME causes fast APP_NOT_FOREGROUND (not_started); foregrounding resumes same pid & ref.
  expect(cli("key", "HOME", "-d", device).delivery).toBe("sent");
  await waitApp(cli as Muse, device, bundle, pid, false);

  const bgTrace = makeTrace(bundle);
  expect(
    cli.error(8, ...evalArgs, ...targetFlags, "--thread", "main", bgTrace.write),
  ).toMatchObject({
    code: "APP_NOT_FOREGROUND",
    data: { execution: "not_started" },
  });
  expect(bgTrace.count()).toBe(0);

  // Bring existing process back to foreground without terminating it.
  sim("launch", device, bundle);
  await waitApp(cli as Muse, device, bundle, pid, true);
  expect(cli(...evalArgs, ...targetFlags, labelRef, "(self as! UILabel).text").value).toBe(
    "Pending",
  );
});
