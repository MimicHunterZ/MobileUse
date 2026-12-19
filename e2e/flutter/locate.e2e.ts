import { SdkMethod, validateCompleteTree } from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { afterAll, expect, it } from "vitest";
import { shell } from "./build.ts";
import { app, catalog, flatten, ios, muse, oneNode, open } from "./fixture.ts";
import { withSdk } from "./rpc.ts";

afterAll(() => muse?.close());

async function capture(rpc: RpcConnection) {
  const tree = validateCompleteTree(
    await rpc.request(SdkMethod.UI_GET_TREE, { includeHidden: true }),
  );
  if (!tree.ok) throw new Error(tree.message);
  const { roots, generation } = tree.value;
  if (!generation) throw new Error("Missing SDK generation");
  const target = oneNode(
    flatten(roots).filter((n) => n.text === "键盘"),
    "first card",
  );
  const query = { generation, localId: target.id };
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
    expect(current.generation).not.toBe(previous.generation);
    await expect(rpc.request(SdkMethod.UI_LOCATE, previous)).rejects.toMatchObject({
      code: "STALE_REF",
    });
    for (const params of [
      { ...current, generation: "" },
      { ...current, localId: 0 },
      { ...current, localId: -1 },
      { ...current, localId: 1.5 },
      { ...current, localId: 2 ** 31 },
      { ...current, localId: "1" },
      { ...current, extra: true },
      { generation: current.generation },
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
    await expect(rpc.request(SdkMethod.UI_LOCATE, current)).rejects.toMatchObject({
      code: "STALE_REF",
    });
    const resumed = await capture(rpc);
    let active = true;
    const stop = rpc.onEvent(({ method, params }) => {
      if (method === SdkMethod.SESSION_FOREGROUND) active = params?.foreground === true;
    });
    try {
      shell("input", "keyevent", "KEYCODE_HOME");
      await expect.poll(() => active, { timeout: 10000 }).toBe(false);
      await expect(rpc.request(SdkMethod.UI_GET_TREE, {})).rejects.toMatchObject({
        code: "APP_NOT_FOREGROUND",
      });
      shell("am", "start", "-W", "--activity-single-top", "-n", `${app}/.MainActivity`);
      await expect.poll(() => active, { timeout: 10000 }).toBe(true);
      await expect(rpc.request(SdkMethod.UI_LOCATE, resumed)).rejects.toMatchObject({
        code: "STALE_REF",
      });
    } finally {
      stop();
    }
  });
});
