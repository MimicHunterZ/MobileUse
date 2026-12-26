import { describe, expect, it } from "vitest";
import {
  APP_ID,
  adb,
  device,
  flatten,
  fullSnapshot,
  launch,
  mobileuseJson,
  requireNode,
  setupDemo,
  sleep,
} from "./demo.ts";

setupDemo();

describe("Android tap regions", () => {
  const open = async (scene: string, compose: boolean) => {
    await launch(
      ["--es", "scene", scene],
      compose ? ".debug.ComposeTapActivity" : ".debug.TapAreaActivity",
    );
    const pid = adb(device, "shell", "pidof", APP_ID).trim();
    const events = () =>
      adb(
        device,
        "logcat",
        "-d",
        "-v",
        "raw",
        `--pid=${pid}`,
        "-s",
        compose ? "ComposeTap:I" : "TapCase:I",
      )
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith("---------"));
    const calls = () =>
      events()
        .filter((line) => line.startsWith("call "))
        .map((line) => line.slice(5));
    let snapshot = fullSnapshot();
    const view = (name: string) =>
      requireNode(
        flatten(snapshot.tree).find(
          (n) => n.text === name || n.label === name || n.testId === name,
        ),
        name,
      );
    const ref = (name: string) => `@${view(name).id}`;
    const tap = (name: string) => {
      const target = name.includes(",") ? name : ref(name);
      const result = mobileuseJson("tap", target);
      expect(result.code, JSON.stringify(result.body)).toBe(0);
      if (name.includes(",")) {
        const [x, y] = name.split(",").map(Number);
        expect(result.body.data.point).toEqual({ x, y });
      } else {
        expect(result.body.data).toMatchObject({ target, ui: { kind: "diff" } });
        expect(result.body.data).not.toHaveProperty("snapshotId");
      }
      return result.body.data.point;
    };
    const reject = (name: string, code: string) => {
      const target = ref(name);
      const before = events();
      const result = mobileuseJson("tap", target);
      expect(result.body.error, JSON.stringify(result.body)).toMatchObject({
        code,
        data: { delivery: "not_sent" },
      });
      expect(result.code).toBe(code === "UNSUPPORTED" ? 6 : 3);
      const current = mobileuseJson("tree", target, "--format", "json").body.data;
      expect(current.snapshotId).not.toBe(snapshot.snapshotId);
      expect(current.snapshotPath).not.toBe(snapshot.snapshotPath);
      expect(current.tree[0].id).toBe(view(name).id);
      expect(events()).toEqual(before);
      return result.body.error.message;
    };
    return {
      events,
      calls,
      view,
      nodes: () => flatten(snapshot.tree),
      screen: snapshot.screen,
      ref,
      tap,
      reject,
      refresh: () => {
        snapshot = fullSnapshot();
      },
    };
  };

  it("clips touch to the parent even when View drawing allows overflow", async () => {
    const { tap, calls, view, reject } = await open("overflow", false);
    expect(tap("partial")).toEqual({ x: 200, y: 375 });
    expect(view("outside").visibility?.kind).not.toBe("offscreen");
    reject("outside", "OFFSCREEN");
    reject("bar", "OFFSCREEN");
    tap("200,400");
    await expect.poll(calls).toEqual(["partial", "under"]);
  });

  it("Compose tap respects padding order and offsets inside clickable", async () => {
    const { tap, calls } = await open("padding", true);
    expect(tap("base")).toEqual({ x: 610, y: 500 });
    tap("lower");
    expect(tap("bottom")).toEqual({ x: 610, y: 1500 });
    await expect.poll(calls).toEqual(["base", "lower", "bottom"]);
  });

  it("Compose tap reuses refs across recomposition and lets the transparent sibling receive Home", async () => {
    const prop = "debug.mobileuse.perf";
    const previous = adb(device, "shell", "getprop", prop).trim();
    try {
      adb(device, "shell", "setprop", prop, "1");
      const { tap, calls, events, view, ref, refresh } = await open("controls", true);
      const pid = adb(device, "shell", "pidof", APP_ID).trim();
      const rpcCount = () =>
        adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "MobileUsePerf:I")
          .split(/\r?\n/)
          .filter((line) => line.startsWith("rpc id=")).length;
      const original = mobileuseJson("find", "Press 0", "--exact").body.data;
      expect(original.matches[0].ref).toBe(ref("Press 0"));
      expect(view("button").actions).toContain("click");
      expect(view("Press 0").actions).not.toContain("click");
      expect(view("Gesture").actions).not.toContain("click");
      expect(view("Home").visibility?.kind).toBe("blocked");
      await expect.poll(rpcCount).toBe(2);
      tap("button");
      tap("custom");
      tap("Press 0");
      tap("Gesture");
      expect(tap("card").x).toBe(750);
      tap("Favorite");
      tap("Home");
      await expect
        .poll(calls)
        .toEqual(["button", "custom", "button", "gesture", "card", "favorite", "nav"]);
      expect(events().filter((line) => line.startsWith("down "))).toHaveLength(7);
      await expect.poll(rpcCount).toBe(16);
      expect(mobileuseJson("find", "Press 0", "--exact").body.data.matches).toEqual([]);
      const current = mobileuseJson("find", "Press 2", "--exact").body.data;
      expect(current.matches[0].ref).toBe(original.matches[0].ref);
      expect(current.snapshotId).not.toBe(original.snapshotId);
      refresh();
      expect(ref("Press 2")).toBe(original.matches[0].ref);
      await expect.poll(rpcCount).toBe(19);
    } finally {
      adb(device, "shell", "setprop", prop, previous || "''");
    }
  });

  it("Compose tap resolves pointer-only blockers, both AndroidView overlap directions and transforms", async () => {
    const { tap, calls, view, nodes } = await open("controls", true);
    const back = view("back");
    const cover = back.visibility;
    if (cover?.kind !== "blocked") throw new Error("Missing pointerInput blocker");
    expect(nodes().find((n) => n.id === cover.byId)).toMatchObject({
      origin: "compose",
      actions: [],
    });
    expect(back.touch?.blockerIds).toContain(cover.byId);
    tap("433,942");
    expect(tap("back")).toEqual({ x: 735, y: 942 });
    expect(nodes().filter((n) => n.text === "nestedNative")).toHaveLength(1);
    expect(tap("nestedNative")).toEqual({ x: 680, y: 430 });
    expect(view("mount-nativeBack").children?.[0]?.id).toBe(view("nativeBack").id);
    tap("450,1125");
    expect(tap("nativeBack")).toEqual({ x: 740, y: 1125 });
    expect(view("composeBack").touch?.blockerIds).toContain(view("nativeFront").id);
    tap("450,1305");
    expect(tap("composeBack")).toEqual({ x: 730, y: 1305 });
    expect(view("Rotated").hitPath).toBeDefined();
    tap("Rotated");
    expect(view("mount-movedNative").hitPath).toBeDefined();
    expect(view("movedNative").bounds).toEqual(view("mount-movedNative").bounds);
    expect(tap("movedNative")).toEqual({ x: 820, y: 1540 });
    await expect
      .poll(calls)
      .toEqual([
        "front",
        "back",
        "nestedNative",
        "composeFront",
        "nativeBack",
        "nativeFront",
        "composeBack",
        "rotated",
        "movedNative",
      ]);
  });

  it("Compose tap uses current clipping and reuses references after scrolling", async () => {
    const { tap, ref, calls, view, refresh, reject, nodes } = await open("scroll", true);
    expect(nodes().some((n) => n.text === "Unplaced")).toBe(false);
    expect(view("Item1").bounds).toMatchObject({ y: 700, height: 300 });
    expect(view("Item1").touch?.clip).toEqual({ x: 0, y: 700, width: 800, height: 50 });
    const old = ref("Item1");
    reject("Item2", "OFFSCREEN");
    const first = tap("Item1");
    expect(first).toEqual({ x: 400, y: 725 });
    tap("Scroll");
    await expect.poll(calls).toEqual(["item1", "scroll"]);
    expect(tap("Item1")).toEqual({ x: 400, y: 550 });
    expect(tap("Item2")).toEqual(first);
    await expect.poll(calls).toEqual(["item1", "scroll", "item1", "item2"]);
    refresh();
    expect(ref("Item1")).toBe(old);
    expect(tap("Item1")).toEqual({ x: 400, y: 550 });
    await expect.poll(calls).toEqual(["item1", "scroll", "item1", "item2", "item1"]);
  });

  it("swipes up from the screen center without an app selector", async () => {
    const { events, screen } = await open("swipe", false);
    const x = Math.floor(screen.width / 2);
    const y = Math.floor(screen.height / 2);
    const result = mobileuseJson("swipe", "up", "--distance", "120");
    expect(result.body, JSON.stringify(result.body)).toMatchObject({
      ok: true,
      data: { deviceId: device, point: { x, y }, end: { x, y: y - 120 }, delivery: "sent" },
    });
    expect(events().filter((line) => line.startsWith("down "))).toEqual([`down ${x}.0 ${y}.0`]);
  });

  it.each([
    ["View", "swipe", false],
    ["Compose", "swipe", true],
    ["AndroidView", "interop", true],
  ] as const)(
    "%s swipe cancels the child and the same reference follows its row",
    async (_, scene, compose) => {
      const { calls, events, tap, ref, view, refresh } = await open(scene, compose);
      const old = ref("Row1");
      expect(view("Row1").bounds.y).toBe(700);
      const target = ref("SwipeList");
      const result = mobileuseJson("swipe", target, "up");
      expect(result.code, JSON.stringify(result.body)).toBe(0);
      const { point, end, ui } = result.body.data;
      expect(ui.kind).toBe("diff");
      expect(end).toEqual({ x: point.x, y: point.y - 450 });
      await expect.poll(calls).toEqual([`cancel${Math.floor((point.y - 400) / 300)}`]);
      expect(events().filter((line) => line.startsWith("down "))).toHaveLength(1);
      const moved = () => mobileuseJson("tree", old, "--format", "json").body.data;
      await expect.poll(() => moved().tree[0].bounds.y).toBe(400);
      expect(moved().snapshotId).not.toBe(ui.snapshotId);
      expect(tap("Row1")).toEqual({ x: 500, y: 550 });
      await expect.poll(() => calls().at(-1)).toBe("tap1");
      refresh();
      expect(view("Row1").bounds.y).toBe(400);
      expect(ref("Row1")).toBe(old);
      expect(tap("Row1")).toEqual({ x: 500, y: 550 });
      await expect
        .poll(calls)
        .toEqual([`cancel${Math.floor((point.y - 400) / 300)}`, "tap1", "tap1"]);
    },
  );

  it("Compose drag leaves the starting row and preserves its live reference", async () => {
    const { calls, ref } = await open("swipe", true);
    const row = ref("Row1");
    const mark = mobileuseJson("logs", "--mark", "--app", APP_ID);
    expect(mark.body.data.state).toBe("active");
    const result = mobileuseJson("drag", row, "950,850", "--pause", "100");
    expect(result.body).toMatchObject({
      ok: true,
      data: {
        delivery: "sent",
        point: { x: 500, y: 850 },
        end: { x: 950, y: 850 },
        logs: { state: "active", cursor: expect.any(String) },
      },
    });
    await expect.poll(calls).toEqual(["cancel1", "drag1"]);
    const recorded = mobileuseJson(
      "logs",
      "--after",
      result.body.data.logs.cursor,
      "--tag",
      "ComposeTap",
      "--text",
      "call drag1",
      "--wait",
      "5s",
    );
    expect(recorded.body.data.entries).toMatchObject([
      {
        source: "app",
        appId: APP_ID,
        sessionId: mark.body.data.sources[0].sessionId,
        message: "call drag1",
      },
    ]);
    expect(result.body.data.ui.kind).toBe("diff");
    const current = mobileuseJson("tree", row, "--format", "json").body.data;
    expect(current.snapshotId).not.toBe(result.body.data.ui.snapshotId);
    expect(current.tree[0]).toMatchObject({ id: Number(row.slice(1)), text: "Row1" });
  });
  it("Compose distinguishes tap, longpress and horizontal swipe at the same point", async () => {
    const { calls, tap, refresh, view } = await open("swipe", true);
    const start = "500,850";
    tap(start);
    await expect.poll(calls).toEqual(["tap1"]);
    expect(mobileuseJson("longpress", start).code).toBe(0);
    await expect.poll(calls).toEqual(["tap1", "long1"]);
    expect(mobileuseJson("swipe", start, "800,850").code).toBe(0);
    await expect.poll(calls).toEqual(["tap1", "long1", "cancel1", "drag1"]);
    refresh();
    expect(view("Row1").bounds.y).toBe(700);
  });

  it("keeps holes, separated strips, independent children and a one-pixel edge", async () => {
    const { calls, events, tap, reject, refresh, view } = await open("areas", false);
    const statusBar = adb(device, "shell", "dumpsys", "input").match(
      /StatusBar.*?touchableRegion=\[0,0\]\[\d+,(\d+)\]/,
    )?.[1];
    if (Number(statusBar) === 128) {
      tap("450,75");
      expect(events()).toEqual([]);
    }
    tap("450,139");
    const under = tap("under");
    expect(under.x).toBe(765);
    if (Number(statusBar) === 128) expect(under.y).toBe(139);
    tap("split");
    tap("hole");
    expect(tap("onePixel").x).toBe(899);
    expect(tap("union")).toEqual({ x: 450, y: 665 });
    tap("listener");
    tap("pass");
    tap("card");
    tap("favorite");
    expect(tap("uncertain")).toEqual({ x: 450, y: 1145 });
    tap("disabled");
    await expect.poll(events).toContain("down 600.0 1530.0");
    reject("rotated", "OFFSCREEN");
    tap("scroll");
    const rotated = tap("rotated");
    refresh();
    expect(view("rotated").hitPath).toBeDefined();
    expect(rotated.x).toBeGreaterThanOrEqual(610);
    expect(rotated.y).toBeGreaterThan(1340);
    await expect
      .poll(calls)
      .toEqual([
        "cover",
        "under",
        "split",
        "hole",
        "onePixel",
        "cover",
        "listener",
        "pass",
        "card",
        "favorite",
        "loading",
        "scroll",
        "rotated",
      ]);
  });

  it("dispatches through a transparent navigation layer without changing the requested ref", async () => {
    const { tap, events, calls, view } = await open("navigation", false);
    const original = mobileuseJson("find", "首页", "--exact").body.data;
    expect(original.matches[0].ref).toBe(`@${view("首页").id}`);
    expect(tap("首页")).toEqual({ x: 160, y: 420 });
    expect(tap("homeIcon")).toEqual({ x: 160, y: 340 });
    expect(tap("消息")).toEqual({ x: 500, y: 420 });
    const bar = Number(
      adb(device, "shell", "dumpsys", "input").match(
        /StatusBar.*?touchableRegion=\[0,0\]\[\d+,(\d+)\]/,
      )?.[1],
    );
    expect(tap("clipped")).toEqual({ x: 450, y: Math.floor((bar + 150) / 2) });
    await expect.poll(calls).toEqual(["home", "home", "parent", "cover"]);
    expect(events().filter((line) => line.startsWith("down "))).toHaveLength(4);
    const current = mobileuseJson("find", "首页", "--exact").body.data;
    expect(current.matches).toEqual(original.matches);
    expect(current.snapshotId).not.toBe(original.snapshotId);
  });

  it("sends one tap without matching other app windows and lets the top window receive it", async () => {
    const { tap, events, calls, refresh, view } = await open("windows", false);
    const downs = () => events().filter((line) => line.startsWith("down "));
    const center = { x: 500, y: 630 };
    tap("openDialog");
    await sleep(500);
    expect(tap("base")).toEqual(center);
    await sleep(500);
    expect(downs()).toHaveLength(1);
    tap("openDialog");
    await sleep(500);
    refresh();
    expect(view("base").visibility?.kind).toBe("blocked");
    expect(tap("base")).toEqual(center);
    await sleep(500);
    expect(downs()).toHaveLength(2);
    tap("openDialog");
    await sleep(500);
    refresh();
    const dialog = tap("dialog");
    await sleep(500);
    tap("openPopup");
    await sleep(500);
    const popup = tap("base");
    expect(popup).toEqual(center);
    for (const [name, point] of [
      ["dialog", dialog],
      ["popup", popup],
    ] as const) {
      const recorded = events()
        .filter((line) => line.startsWith(name))
        .map((line) => line.split(" ").slice(1).map(Number));
      expect(recorded.map((row) => row[0])).toEqual([0, 1]);
      for (const [, x, y, rawX, rawY] of recorded) {
        expect([rawX, rawY]).toEqual([point.x, point.y]);
        expect(x).toBe(name === "dialog" ? 250 : 500);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThan(260);
        expect(rawY).toBeGreaterThan(Number(y));
      }
    }
    await expect
      .poll(calls)
      .toEqual(["openDialog", "openDialog", "openDialog", "dialog", "openPopup", "popup"]);
    expect(downs()).toHaveLength(4);
  });

  it("keeps coordinate controls for drawer and search overlap", async () => {
    const { tap, calls, view } = await open("controls", false);
    tap("727,263");
    tap("menu");
    const { y, height } = view("title").bounds;
    tap(`303,${y + height / 2}`);
    tap("title");
    await expect.poll(calls).toEqual(["drawer", "menu", "search", "title"]);
  });

  it.each(["View tap", "Compose tap"])(
    "%s uses the five exposed px above the IME and rejects the fully covered control",
    async (kind) => {
      const compose = kind === "Compose tap";
      const setting = "show_ime_with_hard_keyboard";
      const previous = adb(device, "shell", "settings", "get", "secure", setting).trim();
      try {
        if (previous !== "1") adb(device, "shell", "settings", "put", "secure", setting, "1");
        const { tap, reject, calls, refresh, view } = await open("keyboard", compose);
        tap(compose ? "editor" : "openIme");
        const top = () =>
          Number(
            adb(device, "shell", "dumpsys", "input").match(
              /InputMethod.*?touchableRegion=\[0,(\d+)\]/,
            )?.[1],
          );
        await expect.poll(top, { timeout: 10000 }).toBeGreaterThan(0);
        await sleep(500);
        const edge = top();
        adb(device, "shell", "input", "text", String(edge));
        refresh();
        if (compose) expect(view("row115").bounds).toMatchObject({ y: edge - 5, height: 131 });
        reject(compose ? "row116" : "lower", "NOT_HITTABLE");
        const point = tap(compose ? "row115" : "strip");
        expect(point.y).toBe(edge - 3);
        await expect.poll(calls).toEqual(compose ? ["row115"] : ["openIme", "strip"]);
      } finally {
        if (previous === "null") adb(device, "shell", "settings", "delete", "secure", setting);
        else if (previous !== "1")
          adb(device, "shell", "settings", "put", "secure", setting, previous);
      }
    },
  );
});
