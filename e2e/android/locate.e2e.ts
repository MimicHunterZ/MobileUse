import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  adb,
  device,
  flatten,
  fullSnapshot,
  launch,
  museJson,
  openScene,
  requireNode,
} from "./demo.ts";

it("locates an XML declaration without guessing from the current View ID", async () => {
  await launch([], ".debug.LocateFixtureActivity");
  const first = fullSnapshot();
  const nodes = flatten(first.tree);
  const resolve = (text: string) => {
    const node = requireNode(
      nodes.find((n) => n.text === text || n.label === text),
      text,
    );
    const ref = `@${node.id}`;
    const data = museJson("locate", ref).body.data;
    expect(data).toMatchObject({ ref, snapshotId: first.snapshotId });
    return data.location;
  };
  expect(resolve("Created in Kotlin")).toMatchObject({ kind: "unavailable" });
  const xml = resolve("XML declaration");
  if (Number(adb(device, "shell", "getprop", "ro.build.version.sdk").trim()) < 29) {
    expect(xml).toMatchObject({ kind: "unavailable" });
    return;
  }
  expect(xml).toMatchObject({
    kind: "xml",
    resource: expect.stringMatching(/:layout\/locate_fixture$/),
    apkPath: expect.any(String),
    candidateLine: expect.any(Number),
  });
  for (const text of ["First duplicate", "Second duplicate"]) {
    const duplicate = resolve(text);
    expect(duplicate.resource).toBe(xml.resource);
    expect(duplicate.candidateLine).toBeUndefined();
  }
  const xmlSource = readFileSync(
    "demos/android/src/debug/res/layout/locate_fixture.xml",
    "utf8",
  ).split("\n");
  expect(xmlSource[xml.candidateLine - 1]).toContain("@+id/locate_xml_label");
  const root = resolve("Included root");
  const child = resolve("Included child");
  expect(root).toMatchObject({
    kind: "xml",
    resource: expect.stringMatching(/:layout\/locate_included$/),
  });
  expect(root.candidateLine).toBeUndefined();
  expect(child).toMatchObject({ kind: "xml", resource: root.resource, candidateLine: 5 });
  expect(resolve("Merged child")).toMatchObject({
    kind: "xml",
    resource: expect.stringMatching(/:layout\/locate_merged$/),
    candidateLine: 3,
  });
  const next = fullSnapshot();
  expect(next.snapshotId).not.toBe(first.snapshotId);
  expect(museJson("locate", `@${nodes[0]?.id}`).body.error.code).toBe("STALE_REF");
});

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
  const site = result.data.location.calls[0];
  expect(site).toMatchObject({ file: "ComposeTapActivity.kt", call: "Button" });
  const source = readFileSync(
    "demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt",
    "utf8",
  ).split("\n");
  expect(source[site.line - 1]).toContain('testTag("button")');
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
    expect(data).toMatchObject({ snapshotId: snapshot.snapshotId, location: { kind: "compose" } });
    const site = data.location.calls[0];
    expect(site).toMatchObject({ file: "DemoCases.kt", call: "Text" });
    const source = readFileSync(
      "demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt",
      "utf8",
    ).split("\n");
    expect(source[site.line - 1]).toContain('testTag("scroll-lazy-item-');
  }
});
