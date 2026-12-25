import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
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
  const { view, nodes, yaml } = capture(true);
  const contents = walk([one(nodes.filter((n) => n.simpleName === "SwiftUISample"))]);
  assert(contents.every((n) => n.origin === "swiftui"));
  const title = one(contents.filter((n) => n.testId === "heading"));
  assert.equal(one(walk([title]).filter((n) => n.text === "SwiftUI page")).label, "Page heading");
  const buttons = contents.filter((n) => n.actions.includes("click"));
  assert.equal(buttons.length, 2);
  const labels = new Set<string>();
  for (const button of buttons) {
    assert.equal(button.role, "button");
    assert.equal(button.testId, button.state.enabled ? undefined : "save");
    const label = one(walk([button]).filter((n) => n.text === "Save"));
    labels.add(ref(label));
    assert.equal(label.state.enabled, button.state.enabled);
    assert(label.bounds.width > 0 && label.bounds.height > 0);
    const row = one(yaml.split("\n").filter((l) => l.includes(` ${ref(button)} [`)));
    assert(row.includes("click") && row.includes("disabled") !== button.state.enabled);
  }
  assert.equal(labels.size, 2);
  const found = query("find", "Save", "--exact");
  refreshed(view, found);
  const expected = nodes
    .filter((n) => [n.text, n.hint, n.label, n.value].includes("Save"))
    .map(ref);
  const refs = found.matches.map((m: Json) => m.ref);
  assert.deepEqual(refs.sort(), expected.sort());
  for (const label of labels) assert(refs.includes(label));
  const match = one<Json>(query("find", "--id", "save").matches);
  expand(view, one(buttons.filter((n) => !n.state.enabled)), match.ref);
  return match.ref as string;
}
test("session discovery, heartbeat, occupied port and SwiftUI diagnostics", async () => {
  const mobileuse = createMobileUse();
  const server = createServer((socket) => socket.destroy());
  try {
    const { bundle } = install(device, "Demo");
    async function verify(name: string, check: (s: Session) => void, mask?: number) {
      const pid = launch(device, bundle, ["-scenario", name], mask);
      try {
        assert(
          mobileuse("devices").devices.some((d: Json) => d.id === device && d.platform === "ios"),
        );
        const app = await waitApp(mobileuse, device, bundle, pid);
        assert.deepEqual(app.modules, ["ui"]);
        assert.deepEqual(await waitApp(mobileuse, device, bundle, pid), app);
        const lock = mobileuse("lock", "-d", device).lockId;
        try {
          check(session(mobileuse, pid, bundle, lock));
        } finally {
          mobileuse("unlock", "--lock", lock);
        }
        if (name === "uikit") {
          const before = mobileuse("daemon", "status");
          await sleep(16000);
          const after = mobileuse("daemon", "status");
          assert(before.pid === after.pid && before.apps === after.apps && after.apps > 0);
        }
      } finally {
        sim("terminate", device, bundle);
      }
      await waitApp(mobileuse, device, bundle, null);
    }
    await verify("uikit", uikit);
    await new Promise<void>((resolve, reject) => {
      server.once("error", (err: NodeJS.ErrnoException) =>
        err.code === "EADDRINUSE" ? resolve() : reject(err),
      );
      server.listen(27100, "127.0.0.1", resolve);
    });
    let prior = "";
    await verify("swiftui", (s) => {
      prior = swiftui(s);
    });
    await verify(
      "swiftui",
      ({ capture, query, expand, target }) => {
        const { view, nodes, tag } = capture(false);
        const stale = mobileuse.error(3, "tap", prior, ...target);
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
    server.close();
    for (const [mask, status, code, reason] of [
      [0, 6, "UNSUPPORTED", "SwiftUI debug records unavailable"],
      [31, 6, "UNSUPPORTED", "SwiftUI debug environment unavailable"],
      [55, 6, "UNSUPPORTED", "Unrecognized SwiftUI debug layout"],
      [35, 1, "INTERNAL", "SwiftUI snapshot merge failed"],
    ] as const) {
      await verify(
        "swiftui",
        ({ target }) => {
          const error = mobileuse.error(status, "tree", "--format", "json", ...target);
          assert(error.code === code && error.message.includes(reason), JSON.stringify(error));
        },
        mask,
      );
    }
  } finally {
    if (server.listening) server.close();
    mobileuse.close();
  }
});
