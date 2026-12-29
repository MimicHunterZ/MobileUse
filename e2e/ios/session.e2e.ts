import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Worker } from "node:worker_threads";
import { IOS_SIMULATOR_PORT_START } from "@mimichunterz/mobileuse-protocol";
import { afterAll, beforeAll, test } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import {
  checkedDiff,
  type Json,
  one,
  ref,
  refreshed,
  type Session,
  saved,
  session,
  walk,
} from "./fixture.ts";
import { device, install, launch, sim, waitApp } from "./host.ts";
import { swiftUIFind, swiftUISample, swiftUIYaml } from "./swiftui.ts";

function uikit({ capture, query, expand }: Session) {
  const { view, full, nodes, pages, yaml, tag } = capture(true);
  assert(full.capturedAt > 0 && !("hasWindowFocus" in view) && !("hasWindowFocus" in full.screen));
  assert(nodes.every((n) => n.origin === "uikit"));
  const page = one(pages),
    root = one(nodes.filter((n) => n.id === page.rootId));
  assert.equal(page.simpleName, "UIViewController");
  assert.deepEqual(view.pages, [`UIViewController ${ref(page)} [root=${ref(root)}]`]);
  assert(yaml.includes(`${root.simpleName} ${ref(root)}`));
  const found = query("find", "--id", "save");
  refreshed(view, found);
  const match = one<Json>(found.matches),
    button = tag("save");
  assert(walk([root]).includes(button));
  assert(
    button.simpleName === "UIButton" &&
      match.className === "UIButton" &&
      button.text === "Save" &&
      match.text === "Save" &&
      match.testId === "save",
  );
  assert(button.state.enabled && button.bounds.width > 0 && button.bounds.height > 0);
  assert(
    match.ref === ref(button) &&
      yaml.includes(`UIButton ${match.ref} [`) &&
      yaml.includes('id="save"'),
  );
  const expanded = expand(view, button);
  const pageView = expand(view, root, ref(page));
  assert.deepEqual(expanded.screen, full.screen);
  assert.deepEqual(pageView.screen, full.screen);
  assert.deepEqual(saved(view), full);
  const snapshots = [view, found, expanded, pageView];
  assert.equal(new Set(snapshots.map((s) => s.snapshotId)).size, snapshots.length);
  assert.deepEqual(
    new Set(readdirSync(dirname(view.snapshotPath)).filter((f) => /^tree-.*\.json$/.test(f))),
    new Set(snapshots.map((s) => basename(s.snapshotPath))),
  );
}
function swiftui({ capture, query, expand }: Session) {
  const { view, nodes, yaml, tag } = capture(true);
  const sample = swiftUISample(nodes);
  swiftUIYaml(sample, yaml);
  const found = query("find", "Save", "--exact");
  refreshed(view, found);
  swiftUIFind(sample, found.matches);
  const button = tag("save");
  const byId = query("find", "--id", "save");
  refreshed(found, byId);
  const match = one<Json>(byId.matches);
  assert.equal(match.ref, ref(button));
  refreshed(byId, expand(view, button, match.ref));
  return match.ref as string;
}

let mobileuse: MobileUse;
let bundle: string;
beforeAll(() => {
  bundle = install(device, "Demo").bundle;
  mobileuse = createMobileUse();
  assert(mobileuse("devices").devices.some((d: Json) => d.id === device && d.platform === "ios"));
});
afterAll(() => mobileuse?.close());

async function verify(name: string, check: (s: Session) => void, mask?: number) {
  const pid = launch(device, bundle, ["-scenario", name], mask);
  try {
    const app = await waitApp(mobileuse, device, bundle, pid);
    assert.deepEqual(app.modules, ["ui", "runtime"]);
    assert.deepEqual(await waitApp(mobileuse, device, bundle, pid), app);
    const lock = mobileuse("lock", "-d", device).lockId;
    try {
      check(session(mobileuse, pid, bundle, lock));
    } finally {
      mobileuse("unlock", "--lock", lock);
    }
  } finally {
    sim("terminate", device, bundle);
  }
  await waitApp(mobileuse, device, bundle, null);
}

test("discovers a UIKit session and preserves the original files across local queries", () =>
  verify("uikit", uikit));

test("handles an occupied port and rejects references from a previous SwiftUI process", async () => {
  // CLI invocations block the test thread. A listener here would delay each
  // probe until the daemon's hello timeout instead of rejecting it immediately.
  const server = new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");
       const ready = () => parentPort.postMessage("ready");
       const server = require("node:net").createServer(socket => socket.destroy());
       server.once("error", (error) => {
         if (error.code !== "EADDRINUSE") throw error;
         ready();
       });
       server.listen(workerData, "127.0.0.1", ready);`,
    { eval: true, workerData: IOS_SIMULATOR_PORT_START },
  );
  try {
    await once(server, "message");
    let prior: { pid: number; reference: string };
    await verify("swiftui", (s) => {
      prior = { pid: s.pid, reference: swiftui(s) };
    });
    await verify(
      "swiftui",
      ({ capture, query, expand, target, pid }) => {
        assert.notEqual(pid, prior.pid);
        const { view, nodes, tag } = capture(false);
        const stale = mobileuse.error(3, "tap", prior.reference, ...target);
        assert.equal(stale.code, "STALE_REF");
        assert.equal(stale.data.delivery, "not_sent");
        const button = one(nodes.filter((node) => node.role === "button" && node.state.enabled));
        expand(view, tag("save"));
        assert.equal(query("locate", ref(button)).location.kind, "unavailable");
        const receipt = query("tap", ref(button));
        assert.equal(receipt.delivery, "sent");
        const ui = checkedDiff(receipt, view);
        assert.deepEqual(ui.added, {});
        assert.deepEqual(ui.removed, []);
        assert.deepEqual(ui.changed, {});
        assert.deepEqual(
          walk(saved(ui).tree).map((node) => node.id),
          nodes.map((node) => node.id),
        );
      },
      63,
    );
  } finally {
    await server.terminate();
  }
});

test.each([
  [0, 6, "UNSUPPORTED", "SwiftUI debug records unavailable"],
  [31, 6, "UNSUPPORTED", "SwiftUI debug environment unavailable"],
  [55, 6, "UNSUPPORTED", "Unrecognized SwiftUI debug layout"],
  [35, 1, "INTERNAL", "SwiftUI snapshot merge failed"],
] as const)("reports the SwiftUI diagnostic for mask %i", async (mask, status, code, reason) => {
  await verify(
    "swiftui",
    ({ target }) => {
      const error = mobileuse.error(status, "tree", "--format", "json", ...target);
      assert(error.code === code && error.message.includes(reason), JSON.stringify(error));
    },
    mask,
  );
});
