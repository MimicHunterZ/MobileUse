import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMuse, type Muse, ROOT } from "../shared/cli.ts";
import { runDirectory } from "../shared/run.ts";
import { fullSnapshot, launch, museJson, openScene, setupDemo } from "./demo.ts";
import {
  adb,
  device,
  flatten,
  forwardList,
  requireNode,
  scopeAdbToApp,
  startActivity,
} from "./device.ts";
import { checkPackagedXml } from "./packaged-xml.ts";

describe("Android XML locate", () => {
  const app = "io.github.mimichunterz.mobileuse.e2e.locate";
  const directory = () => join(runDirectory(), "xml-locate");
  const apk = (kind: string) => join(directory(), `${kind}.apk`);
  let cli: Muse;
  let installed = false;
  let otherForwards: string[];
  let api: number;
  let aapt: string;

  beforeAll(() => {
    const packages = adb(device, "shell", "pm", "list", "packages", app).split(/\r?\n/);
    expect(packages).not.toContain(`package:${app}`);
    execFileSync("bash", [join(ROOT, "e2e/android/build-locate.sh"), directory()], {
      stdio: "inherit",
    });
    aapt = readFileSync(join(directory(), "aapt.txt"), "utf8").trim();
    api = Number(adb(device, "shell", "getprop", "ro.build.version.sdk").trim());
    otherForwards = forwardList();
    cli = createMuse();
    scopeAdbToApp(cli, app);
    cli.env.MUSE_DEVICE = device;
    cli.env.MUSE_APP = app;
    cli.env.MUSE_LOCK = cli("lock", "-d", device, "--note", "android XML locate e2e").lockId;
  });

  afterAll(() => {
    try {
      if (cli) {
        try {
          if (cli.env.MUSE_LOCK) cli("unlock");
        } finally {
          cli.close();
        }
      }
    } finally {
      if (installed) adb(device, "uninstall", app);
      if (otherForwards) {
        const remaining = forwardList();
        for (const row of otherForwards) expect(remaining).toContain(row);
      }
    }
  });

  async function load(kind: "baseline" | "tagged", ...extras: string[]) {
    const answer = adb(device, "install", "-r", apk(kind));
    installed = true;
    expect(answer).toContain("Success");
    adb(device, "shell", "am", "force-stop", app);
    await startActivity(cli, app, ".LocateFixtureActivity", ...extras);
    const snap = cli("tree", "--full", "--format", "json");
    const nodes = flatten(snap.tree);
    return {
      snap,
      see(text: string) {
        const node = requireNode(
          nodes.find((n) => n.text === text || n.label === text),
          text,
        );
        const ref = `@${node.id}`;
        const data = cli("locate", ref);
        expect(data).toMatchObject({ ref, snapshotId: snap.snapshotId });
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
      resource: declaration(file),
      apkPath: apkLayout(file),
      ...(candidateLine === undefined ? {} : { candidateLine }),
    });
  }

  it("preserves effective Debug resources and keeps Release unmarked", () => {
    const evidence = checkPackagedXml(aapt, apk("baseline"), apk("tagged"), apk("release"));
    writeFileSync(join(directory(), "apk-equivalence.json"), JSON.stringify(evidence));
  });

  it("uses only platform evidence without a marker and rejects an old reference", async () => {
    const { snap, see } = await load("baseline");
    expect(see("Created in code")).toMatchObject({ kind: "unavailable" });
    expectSystem(see("XML declaration"), "locate_fixture", 4);
    expectSystem(see("Business tag"), "locate_fixture");
    expectSystem(see("First duplicate"), "locate_fixture");
    expectSystem(see("Second duplicate"), "locate_fixture");
    expectSystem(see("Included root"), "locate_included");
    expectSystem(see("Included child"), "locate_included", 5);
    expectSystem(see("Merged child"), "locate_merged", 3);
    const obsolete = `@${flatten(snap.tree)[0]?.id}`;
    const next = cli("tree", "--full", "--format", "json");
    expect(next.snapshotId).not.toBe(snap.snapshotId);
    const { stdout } = cli.raw("locate", obsolete);
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: { code: "STALE_REF" } });
  });

  it("returns exact original XML lines from actual Debug View tags", async () => {
    const { see } = await load("tagged");
    expect(see("Legacy scroll")).toEqual({
      kind: "xmlSource",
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
        resource: declaration(file),
        origin: "project",
        owner: ":locate-fixture",
        sourcePath: `src/main/${apkLayout(file)}`,
        line,
      });
    }
    expect(see("Created in code")).toMatchObject({ kind: "unavailable" });
  });

  it("falls back for a real tag corrupted after View inflation", async () => {
    const { see } = await load("tagged", "--ez", "corruptMarker", "true");
    expectSystem(see("XML declaration"), "locate_fixture", 4);
    expect(see("First duplicate")).toMatchObject({ kind: "xmlSource" });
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
    expect(museJson("locate", ref).body.data.location.kind).toBe("unavailable");
    await openScene("structure/native");
    await expect
      .poll(() => museJson("locate", ref).body)
      .toMatchObject({
        ok: false,
        error: { code: "STALE_REF" },
      });
    expect(museJson("find", "一季度", "--exact").body.data).toMatchObject({
      snapshotId: snapshot.snapshotId,
      matches: [{ ref }],
    });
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
    const result = museJson("locate", ref).body;
    expect(result).toMatchObject({
      ok: true,
      data: { snapshotId: snapshot.snapshotId, ref, location: { kind: "compose" } },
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
      const data = museJson("locate", `@${node.id}`).body.data;
      expect(data).toMatchObject({
        snapshotId: snapshot.snapshotId,
        location: { kind: "compose" },
      });
      expectCall(data.location.calls[0], "DemoCases.kt", "Text", 'testTag("scroll-lazy-item-');
    }
  });
});
