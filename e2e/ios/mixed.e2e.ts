import assert from "node:assert/strict";
import { SdkMethod } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { createMuse } from "../shared/cli.ts";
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
    const { view, nodes, pages, tag, yaml, full } = capture(true);
    verifyIds(nodes, pages);
    const field = tag("name"),
      toggle = tag("enabled"),
      scroll = tag("list");
    assert([field, toggle, scroll].every((n) => n.origin === "uikit"));
    assert.deepEqual(field.actions, ["setText"]);
    assert(field.hint === "Name" && !field.state.focused);
    assert(toggle.role === "switch" && yaml.includes("Available"));
    assert.deepEqual(scroll.actions, ["scroll"]);
    assert(scroll.state.scrollable);
    for (const key of ["name", "enabled", "list", "inner", "outer", "star"]) {
      assert(yaml.includes(` ${ref(tag(key))} [`) && yaml.includes(`id="${key}"`));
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
    assert(nested.includes(tag("panel")) && nested.includes(tag("inner")));
    assert.deepEqual(
      nested
        .filter((n) => n.actions.includes("click"))
        .map((n) => n.testId)
        .sort(),
      ["inner", "outer", "star"],
    );
    assert(walk([tag("inner")]).some((n) => n.text === "Inner title"));
    assert(tag("star").origin === "uikit" && tag("inner").origin === "swiftui");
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
    const muse = createMuse();
    try {
      await waitApp(muse, device, bundle, pid);
      const lock = muse("lock", "-d", device).lockId;
      try {
        verify(session(muse, pid, bundle, lock));
      } finally {
        muse("unlock", "--lock", lock);
      }
    } finally {
      muse.close();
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
test("unavailable SwiftUI data rejects partial snapshots", () =>
  run(
    "Demo",
    ["-scenario", "mixed-hosts"],
    ({ muse, target }) => {
      for (const args of [
        ["tree", "--format", "json"],
        ["find", "--id", "save"],
      ]) {
        const error = muse.error(6, ...args, ...target);
        assert(
          error.code === "UNSUPPORTED" &&
            error.message.includes("SwiftUI debug records unavailable"),
        );
      }
    },
    0,
  ));
