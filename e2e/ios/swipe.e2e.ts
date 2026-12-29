import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, expect, test } from "vitest";
import { parseMobileUseJson } from "../shared/cli.ts";
import {
  checkedDiff,
  dataFile,
  helperPid,
  type Json,
  node,
  one,
  ref,
  run,
  saved,
  walk,
} from "./fixture.ts";
import { device, install } from "./host.ts";

beforeAll(() => {
  install(device, "Demo");
  install(device, "Lifecycle");
});

test("SwiftUI horizontal drag and vertical scroll", () =>
  run("Demo", ["-scenario", "gestures"], async ({ tree, pid, bundle, query }) => {
    const file = dataFile(device, bundle, `callbacks-${pid}`);
    rmSync(file, { force: true });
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
  }));
test.each(["swipe", "gesture", "competing"])(
  "UIKit %s interruption, lock expiry and recovery",
  (kind) =>
    run("Lifecycle", kind === "competing" ? ["-competingDoubleTap"] : [], async (session) => {
      const { tree, mobileuse, bundle, pid, query, expand } = session;
      const pan = dataFile(device, bundle, `pan-${pid}`);
      const events = dataFile(device, bundle, `events-${pid}`);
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
      for (const action of ["cancel", "timeout", "unlock", "expiry", "disconnect"] as const) {
        if (kind === "competing" && action !== "cancel") break;
        const lock = (...args: string[]) => {
          session.lock = mobileuse("lock", "-d", device, ...args).lockId;
        };
        if (action === "expiry") {
          mobileuse("unlock", "--lock", session.lock);
          lock("--ttl", "1500ms");
        }
        const helper = action === "disconnect" ? helperPid(mobileuse, device) : 0;
        rmSync(pan, { force: true });
        const args =
          kind !== "gesture"
            ? [
                "swipe",
                scroll(),
                "up",
                "--distance",
                "0.8",
                "--duration",
                "3000",
                ...session.target,
              ]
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
            const { error } = JSON.parse(body);
            console.log("interrupt", kind, action, body);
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
        const started = Date.now();
        const delta = checkedDiff(query("tap", ref(toggle)), baseline);
        const changed = delta.changed[ref(toggle)];
        const captured = node(saved(delta), "toggle");
        console.log(
          "recovery",
          JSON.stringify({
            kind,
            action,
            started,
            replied: Date.now(),
            ref: ref(toggle),
            previous: toggle.state.checked,
            captured: captured.state.checked,
            current: changed?.state?.checked,
            changes: Object.keys(delta.changed),
          }),
        );
        if (!changed?.state) {
          const actual = node(tree(), "toggle");
          console.log(
            "observed",
            ref(actual),
            actual.state.checked,
            Date.now(),
            readFileSync(events, "utf8"),
          );
        }
        if (kind === "competing") {
          assert.equal(ref(captured), ref(toggle));
          assert.equal(changed?.state?.checked ?? toggle.state.checked, captured.state.checked);
          await expect.poll(() => readFileSync(events, "utf8").includes(" change ")).toBe(true);
        } else {
          assert.notEqual(delta.changed[ref(toggle)].state.checked, toggle.state.checked);
        }
        if (action === "disconnect") assert.notEqual(helperPid(mobileuse, device), helper);
        view = tree();
        assert.notEqual(node(view, "toggle").state.checked, toggle.state.checked);
      }
      rmSync(pan);
      console.log("trace", kind, readFileSync(events, "utf8"));
    }),
);
