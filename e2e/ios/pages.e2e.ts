import assert from "node:assert/strict";
import { test } from "vitest";
import { one, ref, run, saved, walk } from "./fixture.ts";

test("page roots, window order and presentation", () =>
  run("Pages", [], async ({ tree, advance, expand, mobileuse, target }) => {
    function snapshot() {
      const view = tree(),
        full = saved(view),
        nodes = walk(full.tree),
        pages = walk(full.pages);
      assert.deepEqual(full.tree, view.tree);
      assert.equal(
        new Set([...nodes, ...pages].map((n) => n.id)).size,
        nodes.length + pages.length,
      );
      assert(pages.every((p) => !("rootId" in p) || nodes.some((n) => n.id === p.rootId)));
      assert(!pages.some((p) => ["DetachedPage", "UnloadedPage"].includes(p.simpleName)));
      assert(!("hasWindowFocus" in full.screen));
      function page(name: string) {
        const item = one(pages.filter((p) => p.simpleName === name)),
          root = one(nodes.filter((n) => n.id === item.rootId));
        assert.equal(expand(view, root, ref(item)).tree[0].id, root.id);
        return root;
      }
      return { nodes, pages, page, full };
    }
    for (let i = 0; i < 2; i++) {
      if (i) await advance(500);
      const { full, page } = snapshot();
      const names = ["low", "main", "peer", "high"];
      const windows = full.tree.filter((w: { testId: string }) => names.includes(w.testId));
      assert.deepEqual(
        windows.map((w: { testId: string }) => w.testId),
        names,
      );
      const { x, y } = windows[0].bounds;
      assert(x && y);
      assert.deepEqual(full.screen.windowOrigin, { x, y });
      assert.equal(page("DetailPage").testId, "detail");
    }
    await advance(500);
    const alert = snapshot(),
      tabs = one(alert.pages.filter((p) => p.simpleName === "UITabBarController"));
    const nav = one(tabs.children?.filter((p) => p.simpleName === "UINavigationController") ?? []);
    assert(
      tabs.isContainer &&
        nav.isContainer &&
        nav.children?.some((p) => p.simpleName === "DetailPage"),
    );
    assert(tabs.children?.some((p) => p.simpleName === "UIAlertController" && p.isPresented));
    assert(!alert.nodes.some((n) => n.actions.includes("drag")));
    assert(walk([alert.page("UIAlertController")]).some((n) => n.text === "Review changes"));
    await advance(500);
    const other = snapshot();
    const old = other.page("OtherPage");
    assert.equal(old.testId, "other");
    const page = one(other.pages.filter((p) => p.simpleName === "OtherPage"));
    assert.equal(page.rootId, old.id);
    assert(!other.pages.some((p) => ["DetailPage", "UIAlertController"].includes(p.simpleName)));
    await advance(500);
    const error = (code: number, ...args: string[]) =>
      mobileuse.error(code, "tree", ...args, "--format", "json", ...target).code;
    assert.equal(error(8), "APP_NOT_FOREGROUND");
    assert.equal(error(8, ref(page)), "APP_NOT_FOREGROUND");
    assert.equal(error(8, ref(old)), "APP_NOT_FOREGROUND");
    await advance(500);
    const restored = snapshot().page("OtherPage");
    assert.equal(restored.testId, "other");
    assert.equal(ref(restored), ref(old));
    const { MOBILEUSE_IOS_MULTISCENE } = process.env;
    if (MOBILEUSE_IOS_MULTISCENE === "1") {
      await advance(2500);
      assert.equal(error(2), "AMBIGUOUS");
    }
  }));
