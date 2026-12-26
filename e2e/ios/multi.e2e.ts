import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { CLI, createMobileUse, ROOT } from "../shared/cli.ts";
import { closeApps, concurrent, pair } from "./dual.ts";
import { checkedDiff, node, ref, session } from "./fixture.ts";
import { install, launch, sim, waitApp } from "./host.ts";
import { tap } from "./tap.ts";

test("key isolation and focus", async () => {
  const mobileuse = createMobileUse(),
    devices = pair();
  const active = new Map<string, string>();
  function reject(status: number, code: string, ...args: string[]) {
    const error = mobileuse.error(status, "key", ...args);
    assert.equal(error.code, code);
    assert.equal(error.data.delivery, "not_sent");
  }
  async function prepare(device: string) {
    const { bundle } = install(device, "Lifecycle"),
      pid = launch(device, bundle, []);
    active.set(device, bundle);
    await waitApp(mobileuse, device, bundle, pid);
    process.kill(pid, "SIGUSR1");
    reject(4, "LOCK_REQUIRED", "DELETE", "-d", device);
    const expired = mobileuse("lock", "-d", device, "--ttl", "50ms").lockId;
    await sleep(80);
    reject(4, "LOCK_REQUIRED", "DELETE", "--lock", expired);
    const lock = mobileuse("lock", "-d", device).lockId;
    const s = session(mobileuse, pid, `${bundle}:${pid}`, lock);
    reject(3, "NOT_FOUND", "DELETE", "--lock", lock, "--app", `${bundle}:0`);
    reject(6, "UNSUPPORTED", "BACK", ...s.target);
    let view = s.tree();
    const field = node(view, "field");
    assert(field.text === "Edited" && field.state.focused);
    assert.equal(node(view, "marker").text, "Item");
    async function key(name: string) {
      const result = await concurrent(
        mobileuse,
        "key",
        name,
        ...(name === "DELETE" ? ["--lock", lock] : s.target),
      );
      const { ui, logs, ...receipt } = result;
      assert.equal(Boolean(logs?.cursor), name !== "DELETE");
      assert.deepEqual(receipt, { deviceId: device, key: name, via: "indigo", delivery: "sent" });
      if (name === "DELETE") assert.equal(ui, undefined);
      else if (name === "ENTER") checkedDiff(result, view);
      else assert(["diff", "unavailable"].includes(ui.kind));
    }
    function currentField() {
      return s.expand(view, field).tree[0];
    }
    function submit() {
      view = s.tree();
      assert.equal(node(view, "marker").text, "Submitted Edite");
    }
    function check(text: string, marker: string) {
      assert.equal(currentField().text, text);
      view = s.tree();
      assert.equal(node(view, "field").text, text);
      assert.equal(node(view, "marker").text, marker);
    }
    async function home(other?: () => void) {
      await key("HOME");
      await waitApp(mobileuse, device, bundle, pid, false);
      assert.equal(
        mobileuse.error(8, "tree", ref(field), "--format", "json", ...s.target).code,
        "APP_NOT_FOREGROUND",
      );
      reject(8, "APP_NOT_FOREGROUND", "DELETE", ...s.target);
      other?.();
      sim("launch", device, bundle);
      await waitApp(mobileuse, device, bundle, pid);
      assert.equal(currentField().text, "Edite");
      assert.equal(node(s.tree(), "field").text, "Edite");
      mobileuse("unlock", "--lock", lock);
    }
    return {
      key,
      currentField,
      submit,
      check,
      home,
      focus() {
        process.kill(pid, "SIGUSR1");
        view = s.tree();
        assert(node(view, "field").state.focused);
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
    await first.home(() => assert.equal(second.currentField().text, "Edite"));
    await second.home();
  } finally {
    closeApps(mobileuse, active);
  }
}, 600000);
test(
  "reference taps, rotation and reconnect",
  () => tap([process.execPath, CLI], `${ROOT}/packages/mobileuse-daemon/dist/mobileuse-indigo`),
  600000,
);
