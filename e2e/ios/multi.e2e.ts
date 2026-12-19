import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { CLI, createMuse, ROOT } from "../shared/cli.ts";
import { closeApps, concurrent, pair } from "./dual.ts";
import { node, session } from "./fixture.ts";
import { install, launch, sim, waitApp } from "./host.ts";
import { tap } from "./tap.ts";

test("key isolation and focus", async () => {
  const muse = createMuse(),
    devices = pair();
  const active = new Map<string, string>();
  function reject(status: number, code: string, ...args: string[]) {
    const error = muse.error(status, "key", ...args);
    assert.equal(error.code, code);
    assert.equal(error.data.delivery, "not_sent");
  }
  async function prepare(device: string) {
    const { bundle } = install(device, "Lifecycle"),
      pid = launch(device, bundle, []);
    active.set(device, bundle);
    await waitApp(muse, device, bundle, pid);
    process.kill(pid, "SIGUSR1");
    reject(4, "LOCK_REQUIRED", "DELETE", "-d", device);
    const expired = muse("lock", "-d", device, "--ttl", "50ms").lockId;
    await sleep(80);
    reject(4, "LOCK_REQUIRED", "DELETE", "--lock", expired);
    const lock = muse("lock", "-d", device).lockId;
    const s = session(muse, pid, `${bundle}:${pid}`, lock);
    reject(3, "NOT_FOUND", "DELETE", "--lock", lock, "--app", `${bundle}:0`);
    reject(6, "UNSUPPORTED", "BACK", ...s.target);
    let view = s.tree();
    const field = node(view, "field");
    assert(field.text === "Edited" && field.state.focused);
    assert.equal(node(view, "marker").text, "Item");
    async function key(name: string) {
      const result = await concurrent(
        muse,
        "key",
        name,
        ...(name === "DELETE" ? ["--lock", lock] : s.target),
      );
      assert.deepEqual(result, { deviceId: device, key: name, via: "indigo", delivery: "sent" });
    }
    function frozen() {
      s.expand(view, node(view, "field"));
    }
    function submit() {
      view = s.tree();
      assert.equal(node(view, "marker").text, "Submitted Edite");
    }
    function check(text: string, marker: string) {
      frozen();
      const current = s.tree();
      assert.equal(node(current, "field").text, text);
      assert.equal(node(current, "marker").text, marker);
    }
    async function home(other?: () => void) {
      await key("HOME");
      await waitApp(muse, device, bundle, pid, false);
      frozen();
      reject(8, "APP_NOT_FOREGROUND", "DELETE", ...s.target);
      other?.();
      sim("launch", device, bundle);
      await waitApp(muse, device, bundle, pid);
      frozen();
      assert.equal(node(s.tree(), "field").text, "Edite");
      muse("unlock", "--lock", lock);
    }
    return {
      key,
      frozen,
      submit,
      check,
      home,
      focus() {
        process.kill(pid, "SIGUSR1");
        assert(node(s.tree(), "field").state.focused);
      },
    };
  }
  try {
    const first = await prepare(devices[0]),
      second = await prepare(devices[1]);
    await Promise.all([first.key("DELETE"), second.key("ENTER")]);
    first.check("Edite", "Item");
    second.check("Edited", "Submitted Edited");
    second.focus();
    await second.key("DELETE");
    for (const app of [first, second]) {
      await app.key("ENTER");
      app.submit();
    }
    await first.home(second.frozen);
    await second.home();
  } finally {
    closeApps(muse, active);
  }
}, 600000);
test(
  "reference taps, rotation and reconnect",
  () => tap([process.execPath, CLI], `${ROOT}/packages/mused/dist/muse-indigo`),
  600000,
);
