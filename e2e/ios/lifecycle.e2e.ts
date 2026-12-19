import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DaemonMethod, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { type Json, node, one, ref, run, same, saved, walk } from "./fixture.ts";
import { device, launch, sim, waitApp } from "./host.ts";
import { wire } from "./wire.ts";

test("snapshot publication, cancellation, background and restart", () =>
  run("Lifecycle", [], async ({ muse, pid, lock, bundle, tree, query, target, expand }) => {
    const files = new Map<string, Json>();
    const field = (view: Json) => node(view, "field");
    const find = () => query("find", "--id", "field");
    function frozen(view: Json) {
      const found = find(),
        match = one<Json>(found.matches),
        item = field(view);
      same(view, found);
      assert(match.ref === ref(item) && match.text === item.text);
      expand(view, item, match.ref);
    }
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
      if (view.tree) assert.deepEqual(view.tree, full.tree);
      else assert.equal(one<Json>(view.matches).ref, ref(field(full)));
      files.set(path, full);
      paths(path);
      const current = { ...full, snapshotPath: path };
      frozen(current);
      return current;
    }
    function error(status: number, ...args: string[]) {
      return muse.error(status, "tree", ...args, "--format", "json", "--full", ...target).code;
    }
    function stale(view: Json) {
      assert.equal(error(3, ref(field(view))), "STALE_REF");
      paths(view.snapshotPath);
      assert.deepEqual(saved(view), files.get(view.snapshotPath));
    }
    function ids(view: Json) {
      return walk([...view.tree, ...view.pages]).map((n) => n.id);
    }
    function recover(previous: Json) {
      stale(previous);
      const current = published(find());
      assert(Math.min(...ids(current)) > Math.max(...ids(previous)));
      return current;
    }
    async function cancel(...apps: string[]) {
      await wire({ path: join(muse.home, "mused.sock") }, async (send, read) => {
        async function sync(id: string, method: string, params: object) {
          send({ id, method, params });
          const response = await read();
          assert(response.id === id && "result" in response, JSON.stringify(response));
        }
        await sync("hello", DaemonMethod.CLI_HELLO, { protocol: PROTOCOL_VERSION });
        for (const app of apps)
          send({ id: app, method: DaemonMethod.TREE_GET, params: { app, lock } });
        await sync("started", DaemonMethod.LOCK_LIST, {});
        for (const id of apps.reverse()) send({ id });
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
    const initial = published(tree());
    assert(
      field(initial).text === "Draft" &&
        !field(initial).state.focused &&
        !node(initial, "toggle").state.checked,
    );
    process.kill(pid, "SIGUSR1");
    frozen(initial);
    expand(initial, initial.tree[0]);
    const edited = published(tree());
    stale(initial);
    assert(Math.min(...ids(edited)) > Math.max(...ids(initial)));
    assert(
      field(edited).text === "Edited" &&
        field(edited).state.focused &&
        node(edited, "toggle").state.checked,
    );
    assert.equal(
      node(initial, "marker").bounds.y - node(edited, "marker").bounds.y,
      80 * edited.screen.scale,
    );
    await cancel(`${bundle}:0`, bundle);
    frozen(edited);
    await paused(() => cancel(bundle));
    const recovered = recover(edited);
    await paused(async () => assert.equal(error(7, "--timeout", "500ms"), "TIMEOUT"));
    const current = recover(recovered);
    sim("launch", device, "com.apple.Preferences");
    await waitApp(muse, device, bundle, pid, false);
    await paused(async () => {
      await sleep(16000);
      frozen(current);
      for (const args of [
        ["tap", ref(field(current))],
        ["tap", "100,100"],
        ["swipe", "up"],
        ["key", "HOME"],
      ]) {
        const result = muse.error(8, ...args, ...target);
        assert(result.code === "APP_NOT_FOREGROUND" && result.data.delivery === "not_sent");
      }
      frozen(current);
      assert.equal(error(8), "APP_NOT_FOREGROUND");
      frozen(current);
      assert.deepEqual(saved(current), files.get(current.snapshotPath));
    });
    sim("launch", device, bundle);
    await waitApp(muse, device, bundle, pid);
    frozen(current);
    const resumed = published(tree());
    stale(current);
    assert.equal(field(resumed).text, "Edited");
    const restarted = launch(device, bundle, []);
    assert.notEqual(restarted, pid);
    await waitApp(muse, device, bundle, restarted);
    assert.equal(field(recover(resumed)).text, "Draft");
  }));
