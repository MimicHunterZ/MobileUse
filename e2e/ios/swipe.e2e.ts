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

appTest("Lifecycle", []).for(["swipe", "gesture", "swipePhases", "gesturePhases"])(
  "UIKit %s interruption, lock expiry and recovery",
  async (kind, { session, callbacks }) => {
    const { tree, mobileuse, pid, query, expand } = session;
    const pan = join(dirname(callbacks), `pan-${pid}`);
    const trace = join(dirname(callbacks), `delivery-${pid}`);
    rmSync(trace, { force: true });
    const expected: string[] = [];
    rmSync(pan, { force: true });
    let view = tree();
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
    const steps = ["cancel", "timeout", "unlock", "expiry", "disconnect"] as const;
    const phases = [1, 4, 8, 12, 16, 19, 22, 26, 30, 35, 40, 50];
    const sequence = kind.endsWith("Phases") ? phases.map(() => "cancel" as const) : steps;
    for (const [index, action] of sequence.entries()) {
      const offset = kind.endsWith("Phases") ? phases[index] : 0;
      const lock = (...args: string[]) => {
        session.lock = mobileuse("lock", "-d", device, ...args).lockId;
      };
      if (action === "expiry") {
        mobileuse("unlock", "--lock", session.lock);
        lock("--ttl", "1500ms");
      }
      const helper = action === "disconnect" ? helperPid(mobileuse, device) : 0;
      rmSync(pan, { force: true });
      const args = kind.startsWith("swipe")
        ? ["swipe", scroll(), "up", "--distance", "0.8", "--duration", "3000", ...session.target]
        : [
            "gesture",
            scroll(),
            "[[[0,0.35,0.9],[3000,0.35,0.1]],[[0,0.65,0.9],[3000,0.65,0.1]]]",
            ...session.target,
          ];
      if (action === "timeout") args.push("--timeout", "1500ms");
      let baseline = view;
      const proc = mobileuse.start(...args);
      const stdout = text(proc.stdout);
      try {
        for (const end = Date.now() + 3000; !existsSync(pan); ) {
          assert(proc.exitCode === null && Date.now() < end, action);
          await sleep(10);
        }
        if (action === "cancel") {
          if (offset) await sleep(offset);
          console.log("kill", kind, index, offset, pid, Date.now());
          proc.kill();
        }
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
          const { error } = JSON.parse(body);
          assert.equal(
            error.code,
            { timeout: "TIMEOUT", unlock: "LOCK_REQUIRED", disconnect: "DISCONNECTED" }[action],
          );
          assert(error.data.delivery === "unknown" && error.data.release === "confirmed");
        }
      } finally {
        if (proc.exitCode === null && !proc.killed) proc.kill();
      }
      const toggle = node(view, "toggle");
      const next = !toggle.state.checked;
      const issued = Date.now();
      const tap = query("tap", ref(toggle));
      const replied = Date.now();
      assert.equal(tap.delivery, "sent", action);
      const delta = checkedDiff(tap, baseline);
      const captured = node(saved(delta), "toggle");
      if (action === "disconnect") assert.notEqual(helperPid(mobileuse, device), helper);
      view = tree();
      const current = node(view, "toggle");
      const events = existsSync(callbacks) ? readFileSync(callbacks, "utf8") : "";
      expected.push(next ? "on" : "off");
      const detail = `${kind} after ${action}: frame=${captured.state.checked} tree=${current.state.checked} callbacks=${events}`;
      console.log(
        "recovery",
        JSON.stringify({
          kind,
          action,
          index,
          offset,
          pid,
          issued,
          replied,
          collected: Date.now(),
          point: tap.point,
          bounds: toggle.bounds,
          changed: delta.changed[ref(toggle)],
          detail,
        }),
      );
      if (
        events !== expected.join("、") ||
        captured.state.checked !== next ||
        current.state.checked !== next ||
        delta.changed[ref(toggle)]?.state?.checked !== next
      ) {
        console.log("incident", pid, readFileSync(trace, "utf8"));
      }
      assert.equal(events, expected.join("、"), detail);
      assert.equal(current.id, toggle.id, detail);
      assert.equal(current.state.checked, next, detail);
      assert.equal(captured.id, toggle.id, detail);
      assert.equal(captured.state.checked, next, detail);
      assert.equal(delta.changed[ref(toggle)]?.state?.checked, next, detail);
    }
    rmSync(pan);
    console.log("delivery", pid, readFileSync(trace, "utf8"));
    rmSync(callbacks);
  },
);
