import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { gestures } from "../../../../e2e/ios/gestures.ts";
import { one, tagged, walk } from "../../../../e2e/ios/nodes.ts";

const here = import.meta.dirname;
const cli = join(here, "../../../../packages/cli/dist/bin.mjs");
const device = "gesture-replay";
const bundle = "io.github.mimichunterz.mobileuse.demo";
const run = promisify(execFile);

function checkTree(roots, scale) {
  const nodes = walk(roots);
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
  return nodes;
}

async function query(executable, home, raw, sample) {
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
    const result = await mobileuse(
      "tree",
      "--full",
      "--format",
      "json",
      "--app",
      bundle,
      "--lock",
      lock,
    );
    await mobileuse("unlock", "--lock", lock);
    lock = undefined;
    sdk.stdin.end("done\n");
    const [status] = await closed;
    assert.equal(status, 0);
    return result;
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

async function verify(executable, home, raw, metadata) {
  const { version } = metadata;
  const sample = JSON.parse(raw);
  for (const key of ["version", "build", "model", "framework"])
    assert.equal(sample[key], metadata[key]);
  assert.equal(sample.scenario, "gestures");
  assert.equal(sample.bundle, bundle);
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
  const truncated = JSON.parse(raw);
  const incomplete = truncated.values[field.value];
  incomplete.fields = [];
  incomplete.incomplete = "probe depth exceeded";
  const negative = spawnSync(executable, [], {
    input: JSON.stringify(truncated),
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(negative.status, 1);
  assert(negative.stderr.includes(`gestures iOS ${version} frame 0 elements[`));
  assert.match(negative.stderr, /\.value\.gesture: probe depth exceeded/);
  const sdk = JSON.parse(execFileSync(executable, [], { input: raw, timeout: 15000 })).result;
  assert.equal(sdk.screen.unit, "pt");
  const local = checkTree(sdk.roots, 1);
  const result = await query(executable, home, raw, sample);
  const { scale } = sample;
  assert.equal(result.screen.unit, "px");
  assert.equal(result.screen.width, scale * sample.screen[1][0]);
  const nodes = checkTree(result.tree, scale);
  assert.deepEqual(
    nodes.map((n) => n.simpleName),
    local.map((n) => n.simpleName),
  );
  const refs = [...nodes, ...walk(result.pages)].map((n) => n.id);
  assert(refs.every((n) => Number.isInteger(n) && n > 0));
  assert.equal(new Set(refs).size, refs.length);
  assert.equal(
    one(result.pages).rootId,
    one(nodes.filter((n) => n.simpleName === "_UIHostingView")).id,
  );
  console.log(`gestures iOS ${version} · ${nodes.length} nodes · SDK → RPC → Daemon → CLI OK`);
}

const scratch = mkdtempSync(join(tmpdir(), "mu-"));
try {
  const executable = join(scratch, "replay");
  execFileSync("bash", [join(here, "build.sh"), scratch], { stdio: "inherit" });
  const { samples } = JSON.parse(readFileSync(join(here, "samples.json")));
  assert.deepEqual(
    samples.map((s) => s.version),
    ["18.5", "26.0.1", "26.5"],
  );
  for (const metadata of samples) {
    const { version, sha256 } = metadata;
    assert.match(metadata.base, /^[a-f0-9]{40}$/);
    assert.match(metadata.captureSourcesSHA256, /^[a-f0-9]{64}$/);
    assert(metadata.toolchain.includes("Xcode"));
    const raw = gunzipSync(readFileSync(join(here, `gestures-${version}.json.gz`)));
    assert.equal(hash("sha256", raw), sha256);
    await verify(executable, mkdtempSync(join(scratch, "run-")), raw, metadata);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
