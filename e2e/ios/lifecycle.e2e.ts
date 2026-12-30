import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DaemonMethod,
  IOS_SIMULATOR_PORT_END,
  IOS_SIMULATOR_PORT_START,
  PROTOCOL_VERSION,
} from "@mimichunterz/mobileuse-protocol";
import { aroundEach, test } from "vitest";
import { deleteAndSubmit } from "../input.ts";
import { type Json, node, one, ref, refreshed, run, type Session, saved, walk } from "./fixture.ts";
import { device, launch, sim, waitApp } from "./host.ts";
import { wire } from "./wire.ts";

type Lifecycle = { session: Session };

// A real TCP connection keeps discovery pending without sending a session hello.
async function holdDiscovery() {
  const server = createServer((socket) => socket.resume());
  for (let port = IOS_SIMULATOR_PORT_END; port >= IOS_SIMULATOR_PORT_START; port--) {
    try {
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
      return server;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    }
  }
  throw new Error("No free iOS discovery port");
}

aroundEach<Lifecycle>((runTest, context) =>
  run("Lifecycle", [], async (session) => {
    const describe = (stage: string) =>
      console.log(
        "prior-app",
        JSON.stringify({
          pid: session.pid,
          bundle: session.bundle,
          stage,
          test: context.task.name,
          at: Date.now(),
          explicitLock: Boolean(session.lock),
          target: session.target[1],
          device,
        }),
      );
    describe("start");
    context.session = session;
    await runTest();
    describe("done");
  }),
);

test<Lifecycle>("live queries keep references through cancellation and background until restart", async ({
  signal,
  session: { mobileuse, pid, lock, bundle, tree, query, target },
}) => {
  const files = new Map<string, Json>();
  const field = (view: Json) => node(view, "field");
  const find = () => query("find", "--id", "field");
  function paths(path: string) {
    const dir = dirname(path);
    assert.deepEqual(
      new Set(
        readdirSync(dir)
          .filter((f) => /^tree-.*\.json$/.test(f))
          .map((f) => join(dir, f)),
      ),
      new Set(files.keys()),
    );
  }
  function published(view: Json) {
    const full = saved(view),
      path = view.snapshotPath;
    assert(!files.has(path));
    if (view.matches) assert.equal(one<Json>(view.matches).ref, ref(field(full)));
    else if (view.pages) assert.deepEqual(view.tree, full.tree);
    else assert.deepEqual(view.tree, [field(full)]);
    files.set(path, full);
    paths(path);
    return { ...full, snapshotPath: path };
  }
  function error(status: number, ...args: string[]) {
    return mobileuse.error(status, "tree", ...args, "--format", "json", "--full", ...target).code;
  }
  function resume(previous: Json) {
    paths(previous.snapshotPath);
    const current = published(tree(ref(field(previous))));
    refreshed(previous, current);
    assert.equal(ref(field(current)), ref(field(previous)));
    assert.equal(field(current).text, "Edited");
    assert.deepEqual(saved(previous), files.get(previous.snapshotPath));
    return current;
  }
  async function cancel(apps: string[], scanning: Promise<unknown> | undefined) {
    await wire({ path: join(mobileuse.home, "daemon.sock") }, async (send, read) => {
      async function sync(id: string, method: string, params: object) {
        send({ id, method, params });
        const response = await read();
        assert(response.id === id && "result" in response, JSON.stringify(response));
      }
      await sync("hello", DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION });
      for (const app of apps)
        send({ id: app, method: DaemonMethod.TREE_GET, params: { app, lock } });
      await sync("started", DaemonMethod.LOCK_LIST, {});
      if (scanning) await scanning;
      for (const id of apps.toReversed()) send({ id });
      await sync("cancelled", DaemonMethod.LOCK_LIST, {});
    });
  }
  async function paused(task: () => Promise<void>) {
    process.kill(pid, "SIGSTOP");
    try {
      await task();
    } finally {
      process.kill(pid, "SIGCONT");
    }
  }
  const discovered = published(find());
  const initial = published(tree());
  console.log(
    "prior-initial",
    JSON.stringify({
      pid,
      stamp: Date.now(),
      state: node(initial, "toggle").state,
      screen: initial.screen,
    }),
  );
  refreshed(discovered, initial);
  assert.equal(ref(field(initial)), ref(field(discovered)));
  assert(
    field(initial).text === "Draft" &&
      !field(initial).state.focused &&
      !node(initial, "toggle").state.checked,
  );
  process.kill(pid, "SIGUSR1");
  const found = find();
  assert.equal(one<Json>(found.matches).text, "Edited");
  const edited = published(found);
  console.log(
    "prior-edited",
    JSON.stringify({
      pid,
      stamp: Date.now(),
      state: node(edited, "toggle").state,
      screen: edited.screen,
    }),
  );
  assert.equal(ref(field(edited)), ref(field(initial)));
  resume(initial);
  assert(
    field(edited).text === "Edited" &&
      field(edited).state.focused &&
      node(edited, "toggle").state.checked,
  );
  assert.equal(
    node(initial, "marker").bounds.y - node(edited, "marker").bounds.y,
    80 * edited.screen.scale,
  );
  const missing = mobileuse.error(
    3,
    "tree",
    "--app",
    `${bundle}:0`,
    "--lock",
    lock,
    "--format",
    "json",
  );
  assert.equal(missing.code, "NOT_FOUND");
  {
    await using listener = await holdDiscovery();
    await cancel([`${bundle}:0`, bundle], once(listener, "connection", { signal }));
  }
  resume(edited);
  await paused(() => cancel([bundle], undefined));
  const recovered = resume(edited);
  await paused(async () => assert.equal(error(7, "--timeout", "500ms"), "TIMEOUT"));
  const current = resume(recovered);
  sim("launch", device, "com.apple.Preferences");
  await waitApp(mobileuse, device, bundle, pid, false);
  await paused(async () => {
    await sleep(16000);
    assert.equal(error(8, ref(field(current))), "APP_NOT_FOREGROUND");
    assert.equal(mobileuse.error(8, "find", "--id", "field", ...target).code, "APP_NOT_FOREGROUND");
    for (const args of [
      ["tap", ref(field(current))],
      ["tap", "100,100"],
      ["swipe", "up"],
      ["key", "HOME"],
    ]) {
      const result = mobileuse.error(8, ...args, ...target);
      assert(result.code === "APP_NOT_FOREGROUND" && result.data.delivery === "not_sent");
    }
    assert.equal(error(8), "APP_NOT_FOREGROUND");
    paths(current.snapshotPath);
    assert.deepEqual(saved(current), files.get(current.snapshotPath));
  });
  sim("launch", device, bundle);
  await waitApp(mobileuse, device, bundle, pid);
  const resumed = resume(current);
  const restarted = launch(device, bundle, []);
  console.log(
    "prior-restart",
    JSON.stringify({ at: Date.now(), previous: pid, current: restarted, bundle }),
  );
  assert.notEqual(restarted, pid);
  await waitApp(mobileuse, device, bundle, restarted);
  assert.equal(error(3, ref(field(resumed))), "STALE_REF");
  const fresh = published(find());
  assert.equal(field(fresh).text, "Draft");
  const issued = (view: Json) => walk([...view.tree, ...view.pages]).map((n) => n.id);
  assert(Math.min(...issued(fresh)) > Math.max(...issued(resumed)));
});

test<Lifecycle>("script rejects BACK and submits edited text with DELETE and ENTER", ({
  session: { mobileuse, pid, tree, query, target },
}) => {
  process.kill(pid, "SIGUSR1");
  const field = node(tree(), "field");
  assert(field.state.focused && field.text === "Edited");
  const error = mobileuse.error(6, "run", 'await mobileuse.input.key("BACK")', ...target);
  assert.equal(error.code, "UNSUPPORTED");
  assert.equal(error.data.delivery, "not_sent");
  const keys = query("run", deleteAndSubmit);
  console.log("prior-key-events", JSON.stringify({ pid, at: Date.now(), keys }));
  assert.deepEqual(keys, [
    { key: "DELETE", delivery: "sent", via: "indigo", ui: "diff" },
    { key: "ENTER", delivery: "sent", via: "indigo", ui: "diff" },
  ]);
  const view = tree();
  assert.equal(node(view, "field").text, "Edite");
  assert.equal(node(view, "marker").text, "Submitted Edite");
});
