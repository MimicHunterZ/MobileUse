import assert from "node:assert/strict";
import { SdkMethod } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
import {
  type Item,
  type Json,
  one,
  ref,
  refreshed,
  run,
  type Session,
  session,
  walk,
} from "./fixture.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";
import { wire } from "./wire.ts";

function verifyIds(nodes: Item[], pages: Item[]) {
  const ids = [...nodes, ...pages].map((n) => n.id).sort((a, b) => a - b);
  assert(ids.every((id) => Number.isSafeInteger(id) && id > 0));
  assert.equal(new Set(ids).size, ids.length);
  assert(pages.every((p) => nodes.some((n) => n.id === p.rootId)));
  return ids;
}
function verify({ capture, expand, query, pid }: Session) {
  function read() {
    const { view, nodes, pages, yaml, full } = capture(true);
    verifyIds(nodes, pages);
    // Accessibility enumeration can copy SwiftUI identifiers onto hosted UIViews.
    const tag = (name: string, origin = "swiftui") =>
      one(nodes.filter((n) => n.testId === name && n.origin === origin));
    const field = tag("name", "uikit"),
      toggle = tag("enabled", "uikit"),
      scroll = tag("list", "uikit");
    assert.deepEqual(field.actions, ["setText"]);
    assert(field.hint === "Name" && !field.state.focused);
    assert(toggle.role === "switch" && yaml.includes("Available"));
    assert.deepEqual(scroll.actions, ["scroll"]);
    assert(scroll.state.scrollable);
    const star = tag("star", "uikit");
    for (const target of [field, toggle, scroll, tag("inner"), tag("outer"), star]) {
      assert(yaml.includes(` ${ref(target)} [`) && yaml.includes(`id="${target.testId}"`));
    }
    assert.deepEqual(
      nodes.filter((n) => n.actions.includes("setText")),
      [field],
    );
    assert.deepEqual(
      nodes.filter((n) => n.actions.includes("scroll")),
      [scroll],
    );
    const outer = tag("outer"),
      nested = walk([outer]);
    assert(nested.includes(tag("panel", "uikit")) && nested.includes(tag("inner")));
    assert.deepEqual(
      nested
        .filter((n) => n.origin !== "a11y" && n.actions.includes("click"))
        .map((n) => n.testId)
        .sort(),
      ["inner", "outer", "star"],
    );
    assert(walk([tag("inner")]).some((n) => n.text === "Inner title"));
    for (const [key, title] of [
      ["raised", "Raised"],
      ["lower", "Lower"],
    ] as const) {
      const branch = walk([tag(key)]);
      assert.deepEqual(branch.map((n) => n.text).filter(Boolean), [title]);
      const mount = one(branch.filter((n) => n.ios?.mountSource)).ios;
      assert(mount.mountSource === "stackOrder" && mount.mountCandidates === 2);
    }
    for (const [key, count] of Object.entries({ ambiguous: 2, back: 3, front: 3, extra: 3 })) {
      const branch = walk([tag(key)]);
      assert(branch.every((n) => n.origin === "swiftui"));
      const mounts = branch.filter((n) => n.ios?.mountSource);
      assert.equal(mounts.length, key === "ambiguous" ? 2 : 1);
      assert(
        mounts.every((n) => n.ios.mountSource === "ambiguous" && n.ios.mountCandidates === count),
      );
    }
    for (const title of ["First", "Second", "Back", "Front", "Extra"])
      assert.equal(one(nodes.filter((n) => n.text === title)).origin, "uikit");
    const mount = one(
      nodes.filter((n) => n.ios?.mountSource === "layout" && walk([n]).includes(scroll)),
    );
    assert(walk([mount]).some((n) => n.text === "Scroll title"));
    const page = one<Item>(full.pages);
    expand(view, one(nodes.filter((n) => n.id === page.rootId)), ref(page));
    const found = query("find", "--id", "outer");
    refreshed(view, found);
    assert.equal(one<Json>(found.matches).ref, ref(outer));
    expand(view, outer);
    return {
      ids: [field.id, toggle.id, scroll.id, outer.id],
      state: [field.text, toggle.state.checked],
      current() {
        return [expand(view, field).tree[0].text, expand(view, toggle).tree[0].state.checked];
      },
    };
  }
  let current = read();
  assert.deepEqual(current.state, ["Draft", false]);
  for (const expected of [
    ["Edited", true],
    ["Draft", false],
  ]) {
    process.kill(pid, "SIGUSR1");
    assert.deepEqual(current.current(), expected);
    const next = read();
    assert.deepEqual(next.ids, current.ids);
    assert.deepEqual(next.state, expected);
    current = next;
  }
}
test("mixed host ownership and local IDs", async () => {
  const { bundle } = install(device, "Demo"),
    pid = launch(device, bundle, ["-scenario", "mixed-hosts"]);
  try {
    const mobileuse = createMobileUse();
    try {
      await waitApp(mobileuse, device, bundle, pid);
      const lock = mobileuse("lock", "-d", device).lockId;
      try {
        verify(session(mobileuse, pid, bundle, lock));
      } finally {
        mobileuse("unlock", "--lock", lock);
      }
    } finally {
      mobileuse.close();
    }
    const listeners = output(
      "lsof",
      "-nP",
      "-a",
      "-p",
      String(pid),
      "-iTCP",
      "-sTCP:LISTEN",
      "-Fn",
    );
    const port = Number(
      one(listeners.split("\n").filter((line) => line.startsWith("n127.0.0.1:"))).split(":")[1],
    );
    await wire({ host: "127.0.0.1", port }, async (send, read) => {
      const hello = (await read()).params;
      assert.equal(hello.device.simulatorUdid, device);
      assert(hello.app.id === bundle && hello.app.pid === pid);
      send({
        method: SdkMethod.SESSION_WELCOME,
        params: { protocol: hello.protocol, daemonVersion: "1", sessionId: "mixed" },
      });
      send({ method: SdkMethod.UI_GET_TREE, id: "mixed", params: { includeHidden: true } });
      const result = (await read()).result;
      const ids = verifyIds(walk(result.roots), walk(result.pages));
      assert(ids[0] === 1 && ids.at(-1) === result.maxLocalId);
    });
  } finally {
    sim("terminate", device, bundle);
  }
});
test("a second SwiftUI capture keeps the accessible controls without a duplicate visible label", () =>
  run("Demo", ["-scenario", "mixed"], ({ capture, query }) => {
    const appAccessibility = /\bApplicationAccessibilityEnabled = 1;/.test(
      sim("spawn", device, "defaults", "read", "com.apple.Accessibility"),
    );
    const first = capture(true);
    const submit = first.tag("submit");
    const found = query("find", "--id", "submit");
    assert.equal(one<Json>(found.matches).ref, ref(submit));
    const next = capture(true);
    assert.equal(next.tag("submit").id, submit.id);
    const toggles = (nodes: Item[]) =>
      nodes.filter((n) => n.origin === "a11y" && n.label === "启用");
    const initial = toggles(first.nodes);
    if (appAccessibility) assert.equal(initial.length, 1);
    assert.deepEqual(toggles(next.nodes).map(ref), initial.map(ref));
    for (const { nodes } of [first, next]) {
      const control = one(nodes.filter((n) => n.origin === "uikit" && n.testId === "enabled"));
      assert(control.state.enabled && control.state.checked);
      for (const toggle of toggles(nodes))
        assert(toggle.state.enabled && toggle.actions.includes("click"));
      const label = one(nodes.filter((n) => n.text === "启用" && !n.visibility));
      assert(label.bounds.width > 0 && label.bounds.height > 0);
    }
  }));

test("a missing environment on the main SwiftUI tree still rejects capture", () =>
  run(
    "Demo",
    ["-scenario", "mixed"],
    ({ mobileuse, target }) => {
      for (const args of [["tree"], ["find", "--id", "submit"]]) {
        const error = mobileuse.error(6, ...args, ...target);
        assert.equal(error.code, "UNSUPPORTED");
        assert.match(error.message, /SwiftUI debug environment unavailable/);
      }
    },
    511 & ~(1 << 5), // omit only the environment
  ));
test("unavailable SwiftUI data rejects partial snapshots", () =>
  run(
    "Demo",
    ["-scenario", "mixed-hosts"],
    ({ mobileuse, target }) => {
      for (const args of [
        ["tree", "--format", "json"],
        ["find", "--id", "save"],
      ]) {
        const error = mobileuse.error(6, ...args, ...target);
        assert(
          error.code === "UNSUPPORTED" &&
            error.message.includes("SwiftUI debug records unavailable"),
        );
      }
    },
    0,
  ));
