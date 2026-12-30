import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, test } from "vitest";
import { parseMobileUseJson } from "../shared/cli.ts";
import {
  checkedDiff,
  dataFile,
  helperPid,
  type Json,
  node,
  one,
  ref,
  type Session,
  saved,
  shareDevice,
  walk,
} from "./fixture.ts";
import { device } from "./host.ts";

const run = shareDevice("test", "Demo", "Lifecycle");

function appTest(host: string, args: string[]) {
  return test.extend<{ session: Session; callbacks: string }>({
    session: async ({ signal }, use) =>
      run(host, args, (session) => {
        signal.throwIfAborted();
        return use(session);
      }),
    callbacks: async ({ session }, use) =>
      use(dataFile(device, session.bundle, `callbacks-${session.pid}`)),
  });
}

beforeEach<{ callbacks: string }>(({ callbacks }) => rmSync(callbacks, { force: true }));

appTest("Demo", ["-scenario", "gestures"])(
  "SwiftUI horizontal drag and vertical scroll",
  async ({ session: { tree, query }, callbacks: file }) => {
    const firstRow = (view: Json) =>
      one(walk(view.tree).filter((n) => n.text === "内容 0")).bounds.y;
    const view = tree(),
      initial = firstRow(view),
      scale = view.screen.scale,
      box = node(view, "scroll-drag").bounds;
    const x = box.x + Math.floor(box.width / 2),
      y = box.y + Math.floor(box.height / 2),
      start = `${x},${y}`;
    const horizontal = query("swipe", start, `${x + 85 * scale},${y}`);
    assert.deepEqual(horizontal.point, { x, y });
    assert.deepEqual(horizontal.end, { x: x + 85 * scale, y });
    await sleep(550);
    assert.equal(firstRow(tree()), initial);
    assert.equal(readFileSync(file, "utf8"), "横拖");
    const vertical = query("swipe", start, "up", "--distance", String(95 * scale));
    assert.deepEqual(vertical.point, { x, y });
    assert.deepEqual(vertical.end, { x, y: y - 95 * scale });
    await sleep(550);
    const after = firstRow(tree()),
      events = readFileSync(file, "utf8");
    assert(["横拖", "横拖、纵拖"].includes(events) && after <= initial);
    assert(events.includes("纵拖") || after < initial);
    rmSync(file);
  },
);

appTest("Lifecycle", []).for(["swipe", "gesture", "swipeLate", "gestureLate"])(
  "UIKit %s interruption, lock expiry and recovery",
  async (kind, { session, callbacks }) => {
    const { tree, mobileuse, pid, query, expand } = session;
    const pan = join(dirname(callbacks), `pan-${pid}`);
    const expected = ["ended"];
    const timeoutMs = 1500;
    const readEvents = () => readFileSync(callbacks, "utf8");
    rmSync(pan, { force: true });
    let view = tree();
    function tapControl(id: "confirm" | "toggle", baseline: Json, step: string) {
      const control = node(view, id);
      const target = ref(control);
      const field = id === "confirm" ? "selected" : "checked";
      const next = !control.state[field];
      const tap = query("tap", target);
      assert.equal(tap.delivery, "sent", step);
      assert.equal(tap.target, target, step);
      const delta = checkedDiff(tap, baseline);
      const captured = node(saved(delta), id);
      view = tree();
      const current = node(view, id);
      const events = readEvents();
      expected.push(id === "confirm" ? "button" : next ? "on" : "off");
      const detail = `${kind} ${step}: frame=${captured.state[field]} tree=${current.state[field]} callbacks=${events}`;
      console.log("control", Date.now(), pid, detail);
      assert.equal(events, expected.join("、"), detail);
      assert.equal(current.id, control.id, detail);
      assert.equal(current.state[field], next, detail);
      assert.equal(captured.id, control.id, detail);
      assert.equal(captured.state[field], next, detail);
      assert.equal(delta.changed[target]?.state?.[field], next, detail);
    }
    const scroll = () =>
      ref(
        one(
          walk(view.tree).filter(
            (n) => n.actions.includes("scroll") && n.simpleName === "UIScrollView",
          ),
        ),
      );
    const marker = node(view, "marker");
    const receipt = query("swipe", scroll(), "up", "--duration", "700");
    const afterSwipe = checkedDiff(receipt, view);
    assert(receipt.target === scroll() && existsSync(pan));
    assert(afterSwipe.changed[ref(marker)].bounds.y < marker.bounds.y);
    assert(expand(view, marker).tree[0].bounds.y < marker.bounds.y);
    view = tree();
    assert(node(view, "marker").bounds.y < marker.bounds.y);
    assert.equal(readEvents(), expected.join("、"));
    for (const action of ["cancel", "timeout", "unlock", "expiry", "disconnect"] as const) {
      const late = kind.endsWith("Late");
      if (late && action !== "timeout") continue;
      const lock = (...args: string[]) => {
        session.lock = mobileuse("lock", "-d", device, ...args).lockId;
      };
      if (action === "expiry") {
        mobileuse("unlock", "--lock", session.lock);
        lock("--ttl", "1500ms");
      }
      const helper = action === "disconnect" || late ? helperPid(mobileuse, device) : 0;
      let paused = false;
      rmSync(pan, { force: true });
      const args = kind.startsWith("swipe")
        ? ["swipe", scroll(), "up", "--distance", "0.8", "--duration", "3000", ...session.target]
        : [
            "gesture",
            scroll(),
            "[[[0,0.35,0.9],[3000,0.35,0.1]],[[0,0.65,0.9],[3000,0.65,0.1]]]",
            ...session.target,
          ];
      if (action === "timeout") args.push("--timeout", `${timeoutMs}ms`);
      let baseline = view;
      const proc = mobileuse.start(...args);
      const stdout = text(proc.stdout);
      try {
        for (const end = Date.now() + 3000; !existsSync(pan); ) {
          assert(proc.exitCode === null && Date.now() < end, action);
          await sleep(10);
        }
        if (late) {
          process.kill(helper, "SIGSTOP");
          paused = true;
          console.log("hold", kind, action, Date.now(), pid, helper, readEvents());
        }
        if (action === "cancel") proc.kill();
        if (action === "unlock") {
          mobileuse("unlock", "-d", device, "--force");
          lock();
        }
        if (action === "expiry") {
          while (mobileuse("locks").locks.some((item: Json) => item.lockId === session.lock)) {
            assert.equal(proc.exitCode, null);
            await sleep(50);
          }
          lock();
          assert.equal(proc.exitCode, null);
        }
        if (action === "disconnect") process.kill(helper, "SIGKILL");
        const body = await stdout;
        if (action === "expiry") {
          const { data } = parseMobileUseJson(body, args).body;
          assert(data.delivery === "sent" && data.target === scroll());
          baseline = checkedDiff(data, view);
        } else if (action !== "cancel") {
          const { error, meta } = JSON.parse(body);
          console.log("receipt", kind, action, Date.now(), pid, readEvents(), body);
          if (late) assert.equal(error.data.release, "unknown", body);
          else if (action === "timeout") assert.equal(error.data.release, "confirmed", body);
          assert.equal(
            error.code,
            { timeout: "TIMEOUT", unlock: "LOCK_REQUIRED", disconnect: "DISCONNECTED" }[action],
          );
          assert.equal(error.data.delivery, "unknown", body);
          if (action === "timeout" && error.data.release === "unknown") {
            // A local RPC timeout also reports unknown but carries no device receipt.
            assert.equal(
              error.message,
              "Input deadline exceeded while awaiting the device receipt",
              body,
            );
            assert(meta.ms >= timeoutMs + 100, body);
          } else {
            assert.equal(error.data.release, "confirmed", body);
          }
        }
      } finally {
        if (paused) {
          process.kill(helper, "SIGCONT");
          console.log("resume", kind, Date.now(), pid, helper);
        }
        if (proc.exitCode === null && !proc.killed) proc.kill();
      }
      expected.push("ended");
      // Cancelling the CLI leaves no receipt. A busy iOS 26 switch can miss even a standalone tap.
      if (action === "cancel") {
        tapControl("confirm", baseline, "cancel delivery");
        assert.equal(node(view, "toggle").state.checked, false);
        baseline = view;
      }
      tapControl("toggle", baseline, action);
      if (action === "disconnect") assert.notEqual(helperPid(mobileuse, device), helper);
    }
    rmSync(pan);
    rmSync(callbacks);
  },
);
