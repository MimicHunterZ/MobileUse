import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import {
  MobileUseDaemonServer,
  resolveMobileUsePaths,
  SimctlBackend,
} from "@mimichunterz/mobileuse-daemon";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";
import { gestures } from "../../../../e2e/ios/gestures.ts";
import { layout } from "../../../../e2e/ios/layout.ts";
import { one, ref, tagged, walk } from "../../../../e2e/ios/nodes.ts";
import { swiftUIFind, swiftUISample, swiftUIYaml } from "../../../../e2e/ios/swiftui.ts";
import { checkChanges } from "./changes.mjs";
import { checkCoordinates } from "./input.mjs";

const here = import.meta.dirname;
const cli = join(here, "../../../../packages/cli/dist/bin.mjs");
const device = "snapshot-replay";
const bundle = "io.github.mimichunterz.mobileuse.demo";
const run = promisify(execFile);

function checkGestures(nodes, scale) {
  const tag = tagged(nodes);
  assert.equal(gestures(nodes, scale).length, 13);
  assert.equal(nodes.filter((n) => n.gesture).length, 9);
  for (const key of ["priority", "simultaneous"]) {
    for (const binding of walk([tag(key)]).filter((n) => n.gesture)) {
      assert.deepEqual(binding.actions, ["click"]);
    }
  }
  assert(walk([tag("outcome")]).some((n) => n.text === "等待操作"));
  assert.equal(tag("exclusive").bounds.width, 260 * scale);
  assert.equal(tag("exclusive").bounds.height, 44 * scale);
  const scroll = one(nodes.filter((n) => n.state.scrollable));
  assert.deepEqual(scroll.actions, ["scroll"]);
  const mount = one(nodes.filter((n) => n.children?.some((child) => child.id === scroll.id)));
  assert.equal(mount.simpleName, "PlatformContainer");
  assert(
    nodes.some(
      (n) =>
        n.ios?.mountSource === "layout" &&
        walk([n]).includes(mount) &&
        walk([n]).includes(tag("scroll-drag")),
    ),
  );
  for (let i = 0; i < 8; i++) assert(nodes.some((n) => n.text === `内容 ${i}`));
}

async function session(executable, home, raw, sample, verify) {
  const file = join(home, "input.json");
  writeFileSync(file, raw);
  const sdk = spawn(executable, [file], { stdio: ["pipe", "pipe", "inherit"], timeout: 30000 });
  const closed = once(sdk, "close");
  let daemon;
  let lock;
  async function mobileuse(...args) {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], {
      env: { MOBILEUSE_HOME: home, PATH: "" },
      timeout: 15000,
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(stderr, "");
    if (args.includes("yaml")) return stdout;
    const result = JSON.parse(stdout);
    assert.equal(result.ok, true);
    return result.data;
  }
  try {
    const lines = createInterface({ input: sdk.stdout });
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(10000) });
    const port = Number(line);
    assert(Number.isInteger(port) && port > 0);
    class Simulator extends SimctlBackend {
      *ports() {
        yield port;
      }
      async listDevices() {
        return [
          {
            id: device,
            model: sample.model,
            platform: "ios",
            osVersion: sample.version,
            state: "online",
          },
        ];
      }
      async listRunningApps(id) {
        assert.equal(id, device);
        return new Map([[sdk.pid, bundle]]);
      }
    }
    daemon = new MobileUseDaemonServer({
      paths: resolveMobileUsePaths(home),
      simulators: new Simulator(),
      backend: {
        watchDevices(publish) {
          publish([]);
          return { close() {} };
        },
        async listAppSockets() {
          assert.fail("unexpected Android scan");
        },
        async openForward() {
          assert.fail("unexpected adb forward");
        },
        async drainForwards() {},
      },
    });
    await daemon.start();
    assert.equal((await mobileuse("daemon", "status")).pid, process.pid);
    const app = one((await mobileuse("apps", "-d", device)).apps);
    assert.equal(app.pid, sdk.pid);
    assert.equal(app.appId, bundle);
    lock = (await mobileuse("lock", "-d", device)).lockId;
    await verify((...args) => mobileuse(...args, "--app", bundle, "--lock", lock));
    await mobileuse("unlock", "--lock", lock);
    lock = undefined;
    sdk.stdin.end("done\n");
    const [status] = await closed;
    assert.equal(status, 0);
  } finally {
    try {
      if (lock) await mobileuse("unlock", "--lock", lock);
    } finally {
      if (sdk.exitCode === null) sdk.kill();
      await daemon?.stop();
      await closed;
    }
  }
}

function direct(executable, data, expectedStatus) {
  // Large multi-frame inputs need no concurrent pipe writer. A signal or an
  // I/O timeout must never count as the expected rejection of a corrupt frame.
  const path = join(scratch, "direct.jsonl");
  writeFileSync(path, data);
  const fd = openSync(path, "r");
  try {
    const result = spawnSync(executable, [], {
      stdio: [fd, "pipe", "pipe"],
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    assert.equal(result.signal, null, result.stderr);
    assert.equal(result.status, expectedStatus, result.stderr);
    return result;
  } finally {
    closeSync(fd);
  }
}

function reject(executable, frames, reason) {
  const data = frames.map((frame) => JSON.stringify(frame)).join("\n");
  assert.match(direct(executable, data, 1).stderr, reason);
}

function gestureInput(executable, sample) {
  const { version } = sample;
  const modifiers = sample.elements
    .filter((e) => e.value !== undefined)
    .map((e) => sample.values[e.value])
    .filter((v) => v.fields.some((f) => f.label === "gesture"));
  assert.equal(modifiers.length, 9);
  if (version === "18.5") {
    const add = modifiers.find((m) => m.type.startsWith("AddGestureModifier<"));
    const name = sample.values[add.fields.find((f) => f.label === "name").value];
    assert.equal(name.style, "optional");
    assert.deepEqual(name.fields, []);
    assert.equal(name.incomplete, undefined);
  } else {
    for (const type of ["HighPriority", "Simultaneous", "Default"])
      assert(modifiers.some((m) => m.type.endsWith(`, ${type}GestureCombiner>`)));
  }
  // Simulate a truncated wrapper. A swallowed miss must not produce an unknown gesture and a green run.
  const field = modifiers[0].fields.find((f) => f.label === "gesture");
  const incomplete = sample.values[field.value];
  incomplete.fields = [];
  incomplete.incomplete = "probe depth exceeded";
  reject(
    executable,
    [sample],
    /gestures iOS .* frame 0 elements\[\d+\]\.value\.gesture: probe depth exceeded/,
  );
}

function swiftUIInput(executable, frames) {
  const first = frames[0];
  const field = (entry, name) =>
    first.values[one(entry.fields.filter((f) => f.label === name)).value];
  const texts = first.elements
    .filter((e) => e.value !== undefined)
    .map((e) => first.values[e.value])
    .filter((v) => v.type === "Text");
  assert.equal(texts.length, 3);
  const storage = (text) => field(text, "storage");
  const heading = one(texts.filter((text) => storage(text).enumCase === "verbatim"));
  assert.equal(texts.indexOf(heading), first.version === "18.5" ? 0 : 2);
  assert.equal(field(storage(heading), "verbatim").scalar, "SwiftUI page");
  const modifier = first.values[one(field(heading, "modifiers").fields).value];
  const label = field(field(field(modifier, "anyTextModifier"), "value"), "label");
  assert.equal(label.style, "optional");
  function key(text) {
    const localized = field(storage(text), "anyTextStorage");
    for (const name of ["bundle", "table"]) {
      const optional = field(localized, name);
      assert.equal(optional.style, "optional");
      assert.deepEqual(optional.fields, []);
      assert.equal(optional.incomplete, undefined);
    }
    const raw = field(localized, "key");
    assert.equal(raw.type, "LocalizedStringKey");
    return field(raw, "key").scalar;
  }
  assert.equal(key(field(label, "some")), "Page heading");
  assert.deepEqual(texts.filter((text) => text !== heading).map(key), ["Save", "Save"]);
  assert(first.localization.locale);
  assert.deepEqual(first.localization.resources, []);
  assert(frames.slice(1).every((frame) => Object.keys(frame.step.before).length > 0));
  assert.deepEqual(Object.values(frames.at(-1).step.validation), [true]);
  // Exercise the sequence and missing-read guards against real nested wrappers.
  reject(executable, frames.slice(0, -1), /expected 7 frames/);
  reject(executable, [first, first, ...frames.slice(2)], /unexpected session or step at frame 1/);
  reject(
    executable,
    [{ ...first, localization: undefined }, ...frames.slice(1)],
    /frame 0 .*unrecorded localization/,
  );
  const last = frames.at(-1);
  reject(
    executable,
    [...frames.slice(0, -1), { ...last, step: { ...last.step, validation: {} } }],
    /frame 6 step\.validation.*unrecorded lifetime/,
  );
  label.fields = [];
  label.incomplete = "missing label payload";
  reject(executable, frames, /frame 0 .*\.label: missing label payload/);
}

async function swiftUIQueries(query, initial) {
  const sample = swiftUISample(walk(initial.tree));
  const { heading, disabled } = sample;
  const yaml = await query("yaml", "tree", "--format", "yaml");
  swiftUIYaml(sample, yaml);
  const found = await query("findSave", "find", "Save", "--exact");
  swiftUIFind(sample, found.matches);
  const title = one((await query("findLabel", "find", "Page heading", "--exact")).matches);
  assert.equal(title.ref, ref(heading));
  assert.equal(title.text, "SwiftUI page");
  assert.equal(title.label, "Page heading");
  const partial = await query("findClass", "find", "aVE", "--class", "Text");
  swiftUIFind(sample, partial.matches);
  const match = one((await query("findID", "find", "--id", "save")).matches);
  assert.equal(match.ref, ref(disabled));
  assert.equal(match.disabled, true);
  assert.deepEqual(match.actions, ["click"]);
  const subtree = await query("expand", "tree", match.ref, "--full", "--format", "json");
  assert.equal(subtree.pages, undefined);
  assert.equal(one(subtree.tree).id, disabled.id);
  assert.deepEqual(walk(subtree.tree).map(ref), walk([disabled]).map(ref));
}

async function verify(executable, home, raw, metadata) {
  const { scenario, version } = metadata;
  const frames = raw
    .toString()
    .split("\n")
    .map((line) => JSON.parse(line));
  for (const frame of frames) {
    for (const key of ["scenario", "version", "build", "model", "framework"])
      assert.equal(frame[key], metadata[key]);
    assert.equal(frame.bundle, bundle);
  }
  const sample = frames[0];
  const replies = direct(executable, raw, 0)
    .stdout.trim()
    .split("\n")
    .map((line) => JSON.parse(line).result);
  assert.equal(replies.length, frames.length);
  function check(nodes, scale, step, visible) {
    if (scenario === "gestures") checkGestures(nodes, scale);
    else if (scenario === "swiftui") {
      const { heading, labels } = swiftUISample(nodes);
      // Verified against the Text storage and inherited environment in the
      // captured graph. A coordinated reordering in tree and find must fail.
      const order = nodes
        .filter((node) => node === heading || labels.includes(node))
        .map((node) => (node === heading ? "heading" : node.state.enabled));
      assert.deepEqual(
        order,
        version === "18.5" ? ["heading", false, true] : [true, false, "heading"],
      );
    } else layout(step, nodes, scale, visible);
  }
  for (const [index, reply] of replies.entries()) {
    assert.equal(reply.screen.unit, "pt");
    check(walk(reply.roots), 1, frames[index].step?.name);
  }
  const { scale } = sample;
  await session(executable, home, raw, sample, async (mobileuse) => {
    const ids = new Set(),
      paths = new Set();
    const snapshots = [];
    let index = 0;
    async function query(step, ...args) {
      const frame = frames[index];
      assert.equal(frame.step?.name ?? "tree", step);
      const output = await mobileuse(...args);
      const view = typeof output === "string" ? parse(output) : output;
      const full = checkSnapshot(view, args);
      ids.add(view.snapshotId);
      paths.add(view.snapshotPath);
      assert.equal(full.screen.width, scale * frame.screen[1][0]);
      const nodes = walk(full.tree);
      const local = walk(replies[index].roots);
      check(nodes, scale, step, view.tree);
      assert.deepEqual(
        nodes.map((n) => n.simpleName),
        local.map((n) => n.simpleName),
      );
      const root = one(full.pages);
      const page = scenario === "layout" ? one(root.children) : root;
      assert.equal(page.rootId, one(nodes.filter((n) => n.simpleName === "_UIHostingView")).id);
      if (scenario === "layout") {
        assert.equal(root.simpleName, "UIViewController");
        assert.equal(page.simpleName, "UIHostingController");
        snapshots.push({
          sequence: index + 1,
          snapshotId: view.snapshotId,
          snapshotPath: view.snapshotPath,
          raw: { screen: full.screen, roots: full.tree, pages: full.pages },
        });
        checkCoordinates(snapshots.at(-1), step);
      }
      if (step === "tree") check(walk(view.tree), scale);
      ++index;
      return output;
    }
    if (scenario === "layout") {
      for (const step of ["initial", "scrolled", "transformed"])
        await query(step, "tree", "--format", "json");
      checkChanges(snapshots);
    } else {
      const initial = await query("tree", "tree", "--full", "--format", "json");
      if (scenario === "swiftui") await swiftUIQueries(query, initial);
      assert.deepEqual(checkSnapshot(initial, ["tree", "--full"]).tree, initial.tree);
    }
    assert.equal(ids.size, frames.length);
    assert.equal(paths.size, frames.length);
  });
  if (scenario === "gestures") gestureInput(executable, sample);
  else if (scenario === "swiftui") swiftUIInput(executable, frames);
  else {
    const rotated = frames[2];
    assert(one(rotated.views.filter((v) => v.host)).native.transform[1] > 0);
    const scroll = rotated.views.find((v) => v.contentSize);
    const insets = scroll.insets;
    delete scroll.insets;
    reject(executable, frames, /frame 2 views\[\d+\]\.scroll: incomplete scroll properties/);
    scroll.insets = insets;
    const root = one(Object.values(rotated.graphs).flat());
    rotated.elements[root].children.push(root);
    reject(executable, frames, /frame 2 elements\[\d+\]: invalid or repeated child/);
    rotated.elements[root].children.pop();
    const window = rotated.views[one(rotated.windows)];
    assert(window.native.hits.some((hit) => hit.receiver !== undefined));
    window.native.hits = [];
    reject(executable, frames, /frame 2 views\[\d+\]\.hits: unrecorded hit/);
  }
  console.log(
    `${scenario} iOS ${version} · ${frames.length} frames · ${walk(replies[0].roots).length} nodes · SDK → RPC → Daemon → CLI OK`,
  );
}

const scratch = mkdtempSync(join(tmpdir(), "mu-"));
try {
  const executable = join(scratch, "replay");
  execFileSync("bash", [join(here, "build.sh"), scratch], { stdio: "inherit" });
  const { samples } = JSON.parse(readFileSync(join(here, "samples.json")));
  const expected = ["gestures", "swiftui", "layout"].flatMap((scenario) =>
    ["18.5", "26.0.1", "26.5"].map((version) => [scenario, version]),
  );
  assert.deepEqual(
    samples.map(({ scenario, version }) => [scenario, version]),
    expected,
  );
  for (const metadata of samples) {
    const { scenario, version, sha256 } = metadata;
    assert.match(metadata.base, /^[a-f0-9]{40}$/);
    assert.match(metadata.captureSourcesSHA256, /^[a-f0-9]{64}$/);
    assert(metadata.toolchain.includes("Xcode"));
    const ext = scenario === "gestures" ? "json" : "jsonl";
    const raw = gunzipSync(readFileSync(join(here, `${scenario}-${version}.${ext}.gz`)));
    assert.equal(hash("sha256", raw), sha256);
    await verify(executable, mkdtempSync(join(scratch, "run-")), raw, metadata);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
