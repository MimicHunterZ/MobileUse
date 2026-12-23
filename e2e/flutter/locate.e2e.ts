import {
  checkSchema,
  SdkMethod,
  type SessionForegroundParams,
  SessionForegroundParamsSchema,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { afterAll, expect, it } from "vitest";
import { parseMuseJson } from "../shared/cli.ts";
import { shell } from "./build.ts";
import {
  app,
  catalog,
  checkDiff,
  flatten,
  ios,
  launch,
  muse,
  oneNode,
  open,
  read,
  target,
} from "./fixture.ts";
import { withSdk } from "./rpc.ts";
import { captureFlutterTree } from "./wait.ts";

afterAll(() => muse?.close());

it("uses references from find before a global tree and preserves the last displayed baseline", async () => {
  const scene = catalog.find((entry) => entry.id === "doubletap");
  if (!scene) throw new Error("Missing doubletap scene");
  await launch(scene);
  const args = ["find", "--id", "double", "--exact", ...target];
  const result = await captureFlutterTree((timeout) =>
    muse.raw(...args, "--timeout", `${timeout}ms`),
  );
  const found = parseMuseJson(result, args).body.data;
  expect(found.matches).toHaveLength(1);
  const ref = found.matches[0].ref;
  const subtree = muse("tree", ref, "--format", "json", ...target);
  expect(subtree.snapshotId).not.toBe(found.snapshotId);
  expect(subtree.tree[0].id).toBe(Number(ref.slice(1)));
  expect(muse("locate", ref, ...target).location.kind).toBe("flutter");
  const initial = muse("doubletap", ref, ...target);
  expect(initial).toMatchObject({
    target: ref,
    delivery: "sent",
    ui: { kind: "full", text: expect.stringContaining(ref) },
  });
  expect(initial.ui.snapshotId).not.toBe(subtree.snapshotId);
  const later = muse(...args);
  expect(later.matches).toMatchObject([{ ref }]);
  expect(later.snapshotId).not.toBe(initial.ui.snapshotId);
  const next = muse("doubletap", ref, ...target);
  checkDiff(next);
  expect(next.ui.baseSnapshotId).toBe(initial.ui.snapshotId);
  await expect.poll(read).toEqual(["double", "double"]);
});

async function capture(rpc: RpcConnection) {
  const tree = validateCompleteTree(
    await rpc.request(SdkMethod.UI_GET_TREE, { includeHidden: true }),
  );
  if (!tree.ok) throw new Error(tree.message);
  const { roots } = tree.value;
  const target = oneNode(
    flatten(roots).filter((n) => n.text === "键盘"),
    "first card",
  );
  const query = { localId: target.id };
  await expect(rpc.request(SdkMethod.UI_LOCATE, query)).resolves.toMatchObject({
    kind: "flutter",
    resolution: "snapshot",
  });
  return query;
}

it("isolates locate across SDK connections and distinguishes malformed parameters", async () => {
  const scene = catalog.find((entry) => entry.id === "groups");
  if (!scene) throw new Error("Missing groups scene");
  const { pid } = await open(scene);
  muse("daemon", "stop");
  const previous = await withSdk(pid, capture);
  await withSdk(pid, async (rpc) => {
    await expect
      .soft(rpc.request(SdkMethod.UI_LOCATE, previous))
      .rejects.toMatchObject({ code: "STALE_REF" });
    const current = await capture(rpc);
    expect(await capture(rpc)).toEqual(current);
    const refreshed = validateCompleteTree(
      await rpc.request(SdkMethod.UI_GET_TREE, { targetIds: [current.localId] }),
    );
    if (!refreshed.ok) throw new Error(refreshed.message);
    expect(
      oneNode(
        flatten(refreshed.value.roots).filter((n) => n.text === "键盘"),
        "first card",
      ).id,
    ).toBe(current.localId);
    for (const params of [
      { ...current, generation: "" },
      { ...current, localId: 0 },
      { ...current, localId: -1 },
      { ...current, localId: 1.5 },
      { ...current, localId: 2 ** 31 },
      { ...current, localId: "1" },
      { ...current, extra: true },
      {},
    ]) {
      await expect
        .soft(rpc.request(SdkMethod.UI_LOCATE, params))
        .rejects.toMatchObject({ code: "INVALID_ARGS" });
    }
    await expect(rpc.request(SdkMethod.UI_LOCATE, current)).resolves.toMatchObject({
      kind: "flutter",
    });
    if (ios) return;

    await expect(
      rpc.request(SdkMethod.UI_GET_TREE, { includeHidden: "invalid" }),
    ).rejects.toMatchObject({ code: "INVALID_ARGS" });
    await expect(rpc.request(SdkMethod.UI_LOCATE, current)).resolves.toMatchObject({
      kind: "flutter",
    });
    const cancel = new AbortController();
    const refresh = rpc.startRequest(SdkMethod.UI_GET_TREE, {}, { signal: cancel.signal });
    cancel.abort();
    await expect(refresh.response).rejects.toMatchObject({ name: "RpcCancelledError" });
    await expect(rpc.request(SdkMethod.UI_LOCATE, current)).resolves.toMatchObject({
      kind: "flutter",
    });
    const resumed = await capture(rpc);
    let active = true;
    const stop = rpc.onEvent(({ method, params }) => {
      if (
        method === SdkMethod.SESSION_FOREGROUND &&
        checkSchema<SessionForegroundParams>(SessionForegroundParamsSchema, params)
      ) {
        active = params.foreground;
      }
    });
    try {
      shell("input", "keyevent", "KEYCODE_HOME");
      await expect.poll(() => active, { timeout: 10000 }).toBe(false);
      await expect(rpc.request(SdkMethod.UI_GET_TREE, {})).rejects.toMatchObject({
        code: "APP_NOT_FOREGROUND",
      });
      shell("am", "start", "-W", "--activity-single-top", "-n", `${app}/.MainActivity`);
      await expect.poll(() => active, { timeout: 10000 }).toBe(true);
      await expect(rpc.request(SdkMethod.UI_LOCATE, resumed)).resolves.toMatchObject({
        kind: "flutter",
      });
    } finally {
      stop();
    }
  });
});
