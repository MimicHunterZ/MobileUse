import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DaemonMethod, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { type Json, node, one, ref, refreshed, run, saved, walk } from "./fixture.ts";
import { device, launch, sim, waitApp } from "./host.ts";
import { wire } from "./wire.ts";

test("live queries keep references through cancellation and background until restart", () =>
  run("Lifecycle", [], async ({ muse, pid, lock, bundle, tree, query, target }) => {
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
      return muse.error(status, "tree", ...args, "--format", "json", "--full", ...target).code;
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
    const discovered = published(find());
    const initial = published(tree());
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
    await cancel(`${bundle}:0`, bundle);
    resume(edited);
    await paused(() => cancel(bundle));
    const recovered = resume(edited);
    await paused(async () => assert.equal(error(7, "--timeout", "500ms"), "TIMEOUT"));
    const current = resume(recovered);
    sim("launch", device, "com.apple.Preferences");
    await waitApp(muse, device, bundle, pid, false);
    await paused(async () => {
      await sleep(16000);
      assert.equal(error(8, ref(field(current))), "APP_NOT_FOREGROUND");
      assert.equal(muse.error(8, "find", "--id", "field", ...target).code, "APP_NOT_FOREGROUND");
      for (const args of [
        ["tap", ref(field(current))],
        ["tap", "100,100"],
        ["swipe", "up"],
        ["key", "HOME"],
      ]) {
        const result = muse.error(8, ...args, ...target);
        assert(result.code === "APP_NOT_FOREGROUND" && result.data.delivery === "not_sent");
      }
      assert.equal(error(8), "APP_NOT_FOREGROUND");
      paths(current.snapshotPath);
      assert.deepEqual(saved(current), files.get(current.snapshotPath));
    });
    sim("launch", device, bundle);
    await waitApp(muse, device, bundle, pid);
    const resumed = resume(current);
    const restarted = launch(device, bundle, []);
    assert.notEqual(restarted, pid);
    await waitApp(muse, device, bundle, restarted);
    assert.equal(error(3, ref(field(resumed))), "STALE_REF");
    const fresh = published(find());
    assert.equal(field(fresh).text, "Draft");
    const issued = (view: Json) => walk([...view.tree, ...view.pages]).map((n) => n.id);
    assert(Math.min(...issued(fresh)) > Math.max(...issued(resumed)));
  }));

test("script rejects BACK and submits edited text with DELETE and ENTER", () =>
  run("Lifecycle", [], ({ muse, pid, tree, query, target }) => {
    process.kill(pid, "SIGUSR1");
    const field = node(tree(), "field");
    assert(field.state.focused && field.text === "Edited");
    const error = muse.error(6, "run", 'await muse.input.key("BACK")', ...target);
    assert.equal(error.code, "UNSUPPORTED");
    assert.equal(error.data.delivery, "not_sent");
    const keys = query(
      "run",
      `const results = []
      for (const name of ["DELETE", "ENTER"]) {
        const { key, delivery, via, ui } = await muse.input.key(name)
        results.push({ key, delivery, via, ui: ui?.kind })
      }
      return results`,
    );
    assert.deepEqual(keys, [
      { key: "DELETE", delivery: "sent", via: "indigo", ui: "diff" },
      { key: "ENTER", delivery: "sent", via: "indigo", ui: "diff" },
    ]);
    const view = tree();
    assert.equal(node(view, "field").text, "Edite");
    assert.equal(node(view, "marker").text, "Submitted Edite");
  }));
