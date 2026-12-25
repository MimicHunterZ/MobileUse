import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMobileUse, type MobileUse, ROOT } from "../shared/cli.ts";
import { apk } from "./build-locate.ts";
import { fullSnapshot, launch, mobileuseJson, openScene, setupDemo } from "./demo.ts";
import { adb, device, flatten, forwardList, requireNode, startActivity } from "./device.ts";
import { packagedXmlTests } from "./packaged-xml.ts";

beforeAll(() => {
  const socket = `localabstract:mobileuse_e2e_${process.pid}`;
  const port = adb(device, "forward", "tcp:0", socket).trim();
  const row = `${device} tcp:${port} ${socket}`;
  return () => {
    const remaining = forwardList();
    if (remaining.includes(row)) adb(device, "forward", "--remove", `tcp:${port}`);
    expect(remaining, "A test daemon removed another session's forward").toContain(row);
  };
});

describe("Android XML locate", () => {
  const app = "io.github.mimichunterz.mobileuse.e2e.locate";
  packagedXmlTests();
  let cli: MobileUse;
  let installed: "baseline" | "tagged" | undefined;
  let api: number;

  beforeAll(() => {
    const packages = adb(device, "shell", "pm", "list", "packages", app).split(/\r?\n/);
    expect(packages).not.toContain(`package:${app}`);
    api = Number(adb(device, "shell", "getprop", "ro.build.version.sdk").trim());
    cli = createMobileUse({ android: { device, app } });
    cli.env.MOBILEUSE_DEVICE = device;
    cli.env.MOBILEUSE_APP = app;
    cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device, "--note", "android XML locate e2e").lockId;
  });

  afterAll(() => {
    try {
      if (cli) {
        try {
          if (cli.env.MOBILEUSE_LOCK) cli("unlock");
        } finally {
          cli.close();
        }
      }
    } finally {
      if (installed) adb(device, "uninstall", app);
    }
  });

  async function load(kind: "baseline" | "tagged", ...extras: string[]) {
    if (installed !== kind) {
      const answer = adb(device, "install", "-r", apk(kind));
      installed = kind;
      expect(answer).toContain("Success");
    }
    adb(device, "shell", "am", "force-stop", app);
    await startActivity(cli, app, ".LocateFixtureActivity", ...extras);
    const snap = cli("tree", "--full", "--format", "json");
    const nodes = flatten(snap.tree);
    const byText = (text: string) =>
      requireNode(
        nodes.find((n) => n.text === text || n.label === text),
        text,
      );
    return {
      snap,
      async checkClick() {
        const node = byText("Business tag");
        expect(node.actions).toContain("click");
        const pid = adb(device, "shell", "pidof", app).trim();
        const clicks = () =>
          adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", "LocateFixture:I")
            .split(/\r?\n/)
            .filter((line) => line.startsWith("click "));
        const before = clicks();
        expect(cli("tap", `@${node.id}`)).toMatchObject({
          delivery: "sent",
          ui: { kind: "diff", baseSnapshotId: snap.snapshotId },
        });
        await expect.poll(clicks).toEqual([...before, "click business retained"]);
      },
      see(text: string) {
        const ref = `@${byText(text).id}`;
        const data = cli("locate", ref);
        expect(data).toEqual({ ref, location: expect.any(Object) });
        return data.location;
      },
    };
  }

  const declaration = (file: string) => `${app}:layout/${file}`;
  const apkLayout = (file: string) => `res/layout/${file}.xml`;

  function expectSystem(location: unknown, file: string, candidateLine?: number) {
    if (api < 29) {
      expect(location).toMatchObject({ kind: "unavailable" });
      return;
    }
    expect(location).toEqual({
      kind: "xml",
      resolution: "live",
      resource: declaration(file),
      apkPath: apkLayout(file),
      ...(candidateLine === undefined ? {} : { candidateLine }),
    });
  }

  it("uses platform evidence and retains the original XML reference across relocking and recapture", async () => {
    const { snap, see, checkClick } = await load("baseline");
    expect(see("Created in code")).toMatchObject({ kind: "unavailable" });
    expectSystem(see("XML declaration"), "locate_fixture", 4);
    expectSystem(see("Business tag"), "locate_fixture");
    expectSystem(see("First duplicate"), "locate_fixture");
    expectSystem(see("Second duplicate"), "locate_fixture");
    expectSystem(see("Included root"), "locate_included");
    expectSystem(see("Included child"), "locate_included", 5);
    expectSystem(see("Merged child"), "locate_merged", 3);
    await checkClick();
    const previousLock = cli.env.MOBILEUSE_LOCK;
    cli("unlock");
    delete cli.env.MOBILEUSE_LOCK;
    cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
    expect(cli.env.MOBILEUSE_LOCK).not.toBe(previousLock);
    expectSystem(see("XML declaration"), "locate_fixture", 4);
    const next = cli("tree", "--full", "--format", "json");
    expect(next.snapshotId).not.toBe(snap.snapshotId);
    expectSystem(see("XML declaration"), "locate_fixture", 4);
  });

  it("returns exact original XML lines from actual Debug View tags", async () => {
    const { see, checkClick } = await load("tagged");
    expect(see("Legacy scroll")).toEqual({
      kind: "xmlSource",
      resolution: "live",
      resource: declaration("legacy"),
      origin: "aar",
      owner: "dev.locate:legacy:1.0",
      sourcePath: apkLayout("legacy"),
      line: 2,
    });
    const examples = [
      ["XML declaration", "locate_fixture", 4],
      ["First duplicate", "locate_fixture", 5],
      ["Second duplicate", "locate_fixture", 7],
      ["Included root", "locate_included", 2],
      ["Included child", "locate_included", 5],
      ["Merged child", "locate_merged", 3],
    ] as const;
    for (const [text, file, line] of examples) {
      expect(see(text)).toEqual({
        kind: "xmlSource",
        resolution: "live",
        resource: declaration(file),
        origin: "project",
        owner: ":locate-fixture",
        sourcePath: `src/main/${apkLayout(file)}`,
        line,
      });
    }
    expect(see("Created in code")).toMatchObject({ kind: "unavailable" });
    await checkClick();
  });

  it("falls back for a real tag corrupted after View inflation", async () => {
    const { see } = await load("tagged", "--ez", "corruptMarker", "true");
    expectSystem(see("XML declaration"), "locate_fixture", 4);
    expect(see("First duplicate")).toMatchObject({ kind: "xmlSource", resolution: "live" });
  });
});

describe("Android virtual node locate", () => {
  setupDemo();
  it("distinguishes an unsupported chart node from a detached one", async () => {
    await openScene("semantics/virtual-chart");
    const snapshot = fullSnapshot();
    const node = requireNode(
      flatten(snapshot.tree).find((n) => n.origin === "a11y" && n.text === "一季度"),
      "bar",
    );
    const ref = `@${node.id}`;
    expect(mobileuseJson("locate", ref).body.data.location.kind).toBe("unavailable");
    await openScene("structure/native");
    await expect
      .poll(() => mobileuseJson("locate", ref).body.error?.code)
      .toMatch(/^(NOT_HITTABLE|STALE_REF)$/);
    const current = mobileuseJson("find", "一季度", "--exact").body.data;
    expect(current.snapshotId).not.toBe(snapshot.snapshotId);
    expect(current.matches).toEqual([]);
  });
});

function expectCall(site: { line: number }, file: string, call: string, marker: string) {
  expect(site).toMatchObject({ file, call });
  const dir = "demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug";
  const lines = readFileSync(join(ROOT, dir, file), "utf8").split("\n");
  expect(lines[site.line - 1]).toContain(marker);
}

describe("Android Compose locate", () => {
  setupDemo();
  it("locates the business Button call from the actual Compose layout identity", async () => {
    await launch([], ".debug.ComposeTapActivity");
    const snapshot = fullSnapshot();
    const button = requireNode(
      flatten(snapshot.tree).find((n) => n.testId === "button"),
      "button",
    );
    const ref = `@${button.id}`;
    const result = mobileuseJson("locate", ref).body;
    expect(result).toMatchObject({
      ok: true,
      data: {
        ref,
        location: { kind: "compose", resolution: "live" },
      },
    });
    expectCall(
      result.data.location.calls[0],
      "ComposeTapActivity.kt",
      "Button",
      'testTag("button")',
    );
  });

  it("locates visible LazyColumn items from their own subcompositions", async () => {
    await openScene("scroll/lazy");
    const snapshot = fullSnapshot();
    for (const id of ["scroll-lazy-item-1", "scroll-lazy-item-2"]) {
      const node = requireNode(
        flatten(snapshot.tree).find((n) => n.testId === id),
        id,
      );
      const data = mobileuseJson("locate", `@${node.id}`).body.data;
      expect(data).toMatchObject({
        ref: `@${node.id}`,
        location: { kind: "compose", resolution: "live" },
      });
      expectCall(data.location.calls[0], "DemoCases.kt", "Text", 'testTag("scroll-lazy-item-');
    }
  });
});
