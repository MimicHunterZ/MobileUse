import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { installCli } from "../../scripts/npm-install.ts";
import { packBuiltCli } from "../../scripts/npm-pack.ts";
import { createMobileUse, ROOT } from "../shared/cli.ts";
import { runDirectory } from "../shared/run.ts";
import { measure } from "../shared/timing.ts";
import { dataFile, helperPid, node, ref } from "./fixture.ts";
import { device, install, launch, output, sim, waitApp } from "./host.ts";

let bundle: string;
beforeAll(() => {
  bundle = install(device, "Geometry").bundle;
});

test("installed CLI starts its bundled daemon and dispatches one tap through Indigo", async () => {
  const dir = runDirectory();
  const root = mkdtempSync("/tmp/mobileuse-pack-");
  try {
    const { MOBILEUSE_E2E_TARBALL: provided } = process.env;
    const tarball = provided
      ? resolve(provided)
      : measure(dir, "npm pack", () => packBuiltCli(dir));
    const version = readFileSync(join(ROOT, "VERSION"), "utf8").trim();
    const { bin } = measure(dir, "npm install", () => installCli(root, tarball, version));
    const cli = createMobileUse({ command: [bin] });
    try {
      for (const name of ["node", "xcrun"])
        symlinkSync(output("which", name), join(cli.home, name));
      cli.env.PATH = cli.home;
      // Check the installed daemon before CoreSimulator starts the first app.
      // A cold app launch can take minutes. Do not retry a failed connection or tap.
      const { locks } = measure(dir, "installed daemon start", () => cli("locks"));
      assert.deepEqual(locks, []);
      const daemon = cli("daemon", "status").pid;
      const pid = launch(device, bundle, ["-referenceTaps", "YES", "-recordCallbacks", "YES"]);
      try {
        const file = dataFile(device, bundle, `callbacks-${pid}`);
        rmSync(file, { force: true });
        await waitApp(cli, device, bundle, pid);
        const lock = measure(dir, "installed CLI lock", () => cli("lock", "-d", device).lockId);
        try {
          const target = ["--app", bundle, "--lock", lock];
          const tree = measure(dir, "installed CLI first tree", () =>
            cli("tree", "--full", "--format", "json", ...target),
          );
          const key = ref(node(tree, "item-A"));
          // This first tap also starts the packaged Indigo helper. Use the
          // same cold-input budget as tap.ts, and still send it exactly once.
          const result = measure(dir, "installed CLI first tap", () =>
            cli("tap", key, "--timeout", "30s", ...target),
          );
          assert.equal(result.delivery, "sent");
          assert.equal(result.via, "indigo");
          assert.equal(result.target, key);
          assert.equal(cli("daemon", "status").pid, daemon);
          assert(helperPid(cli, device) > 0);
          await expect
            .poll(() => (existsSync(file) ? readFileSync(file, "utf8") : ""), { timeout: 3000 })
            .toBe("item-A");
          assert.equal(
            node(cli("tree", "--full", "--format", "json", ...target), "offset").value,
            "item-A",
          );
        } finally {
          cli("unlock", "--lock", lock);
        }
      } finally {
        sim("terminate", device, bundle);
      }
    } finally {
      cli.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 300_000);
