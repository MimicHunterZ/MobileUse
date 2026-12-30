import { once } from "node:events";
import type { GestureTracks, InputParams } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { AdbInput } from "./adb-input.ts";
import { executeInput } from "./input-execution.ts";
import { prepareGesture } from "./input-gesture.ts";
import { TrackProgress } from "./track-progress.ts";
import { prepareTracks } from "./tracks.ts";

const screen = { width: 1080, height: 1920, rotation: 0 };
const target = { ref: 12 };
const bounds = { x: 100, y: 300, width: 400, height: 200 };
const geometry = {
  shape: { bounds, clip: { x: 200, y: 330, width: 100, height: 60 }, paths: [] },
  window: bounds,
  touchable: true,
  avoid: [{ bounds, paths: [] }],
};
const { quantize } = new AdbInput("adb");
function request(tracks: GestureTracks) {
  return { action: "gesture", tracks, deadlineMs: 10000 } as const satisfies InputParams;
}

const hold = prepareTracks(
  request([
    [
      [0, 320, 810],
      [900, 320, 810],
    ],
  ]),
  screen,
  undefined,
  quantize,
);

it("preserves expiry before the first DOWN even after the recovery contact was announced", async () => {
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  const result = executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    new AbortController().signal,
    async () => ({
      checkBeforeSend: () => locks.authorize(lockId, "device"),
      async send({ onSubmit, signal }) {
        const progress = new TrackProgress(hold).start(onSubmit());
        progress.receive("contacts [80788,[0,320,810]]");
        locks.release({ lockId });
        return progress.finish("expired", signal);
      },
    }),
  );
  await expect(result).rejects.toMatchObject({
    code: "LOCK_REQUIRED",
    data: { delivery: "not_sent" },
  });
});

it.each(["confirmed", "unknown"])(
  "reports release=%s at timeout and queues input until release",
  async (release) => {
    const locks = new LockManager();
    const { lockId: lock } = locks.acquire("device");
    const params = { lock, deadlineMs: Date.now() + 5000 };
    const signal = new AbortController().signal;
    const allowRelease = Promise.withResolvers<void>();
    const order: string[] = [];
    const result = executeInput(locks, params, 100, signal, async () => ({
      checkBeforeSend: () => locks.authorize(lock, "device"),
      async send({ onSubmit, signal }) {
        const progress = new TrackProgress(hold).start(onSubmit());
        progress.receive("contacts [80788,[0,320,810]]");
        await once(signal, "abort");
        if (release === "unknown") await allowRelease.promise;
        order.push("released");
        return progress.finish("released", signal);
      },
    }));
    const next = locks.enqueueLocked(params, signal, async () => order.push("next"));
    try {
      await expect(result).rejects.toMatchObject({
        code: "TIMEOUT",
        message:
          release === "unknown"
            ? "Input deadline exceeded while awaiting the device receipt"
            : "Input deadline exceeded",
        data: { delivery: "unknown", release },
      });
      if (release === "unknown") expect(order).toEqual([]);
    } finally {
      allowRelease.resolve();
      await next;
    }
    expect(order).toEqual(["released", "next"]);
  },
);

it("uses one full, unclipped bound for all segments including outside starts and holds", () => {
  const input = request([
    [
      [0, -0.2, 0.5],
      [800, 0.5, 0.5],
      [1200, 1.2, 0.5],
      [1500, 1.2, 0.5],
    ],
    [
      [400, 0.65, 0.5],
      [1000, 0.8, 0.5],
    ],
  ]);
  expect(prepareGesture({ ...input, target }, screen, { start: geometry }, quantize)).toEqual({
    action: "gesture",
    peak: 2,
    plannedDurationMs: 1500,
    frames: [
      { time: 0, up: [], segments: [[0, 20, 400, 800, 300, 400]] },
      { time: 400, up: [], segments: [[1, 360, 400, 1000, 420, 400]] },
      { time: 800, moveOnly: true, up: [], segments: [[0, 300, 400, 1200, 580, 400]] },
      { time: 1000, up: [1], segments: [] },
      { time: 1200, moveOnly: true, up: [], segments: [[0, 580, 400, 1500, 580, 400]] },
      { time: 1500, up: [0], segments: [] },
    ],
  });
});

it("preflights later contacts and intermediate positions before and after float conversion", () => {
  for (const x of [-0.3, 2.45, 2.44999999, Number.MAX_VALUE]) {
    const input = request([
      [
        [0, 0, 0],
        [80, 0, 0],
      ],
      [
        [90, 0, 0],
        [200, x, 0],
        [210, 0, 0],
      ],
    ]);
    expect(() => prepareTracks({ ...input, target }, screen, geometry, quantize)).toThrow(
      expect.objectContaining({ code: "INVALID_ARGS" }),
    );
  }
  for (const x of [-1e-50, 1079.999999, 1080]) {
    expect(() =>
      prepareTracks(
        request([
          [
            [0, 0, 0],
            [1, x, 0],
          ],
        ]),
        screen,
        undefined,
        quantize,
      ),
    ).toThrow(expect.objectContaining({ code: "INVALID_ARGS" }));
  }
  const bound = {
    ...request([
      [
        [0, 0, 0],
        [2, 1, 1],
      ],
    ]),
    target,
  };
  expect(() => prepareTracks(bound, screen, undefined, quantize)).toThrow(
    expect.objectContaining({ code: "STALE_REF" }),
  );
  for (const width of [0, -1, 980]) {
    const start = { ...geometry, shape: { ...geometry.shape, bounds: { ...bounds, width } } };
    expect(() => prepareTracks(bound, screen, start, quantize)).toThrow(
      expect.objectContaining({ code: width > 0 ? "INVALID_ARGS" : "UNSUPPORTED" }),
    );
  }
});

it("recycles the departed ID before adding at the same instant without renumbering a survivor", () => {
  const input = request([
    [
      [100, 4, 5],
      [300, 7, 8],
    ],
    [
      [0, 1, 2],
      [100, 2, 3],
    ],
    [
      [5, 8, 9],
      [100, 9, 10],
      [400, 11, 12],
    ],
  ]);
  const plan = prepareTracks(input, screen, undefined, quantize);
  expect(plan.peak).toBe(2);
  expect(plan.frames[2]).toEqual({
    time: 100,
    up: [0],
    segments: [
      [0, 4, 5, 300, 7, 8],
      [1, 9, 10, 400, 11, 12],
    ],
  });
  expect(plan.frames.at(-1)?.up).toEqual([1]);
});

it("retains all 34 contacts in 17 disjoint pairs and every dense reversal", () => {
  const tracks: GestureTracks = Array.from({ length: 34 }, (_, i) => {
    const time = Math.floor(i / 2) * 180;
    return [
      [time, 100 + i, 500],
      [time + 80, 100 + i, 500],
    ];
  });
  const plan = prepareTracks(request(tracks), screen, undefined, quantize);
  expect(plan.peak).toBe(2);
  expect(plan.frames).toHaveLength(34);
  expect(plan.frames.flatMap((f) => f.up)).toHaveLength(34);
  const dense = request([
    [
      [0, 360, 600],
      [100, 360, 600],
      [108, 270, 600],
      [116, 360, 600],
      [300, 360, 600],
    ],
  ]);
  expect(prepareTracks(dense, screen, undefined, quantize).frames).toMatchObject([
    { time: 0 },
    { time: 100, moveOnly: true },
    { time: 108, moveOnly: true },
    { time: 116, moveOnly: true },
    { time: 300 },
  ]);
});
