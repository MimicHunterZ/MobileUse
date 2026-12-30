import type { GestureTracks, InputParams } from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { quantizeAndroidPoint as quantize } from "./adb-input.ts";
import { TouchReceipt } from "./adb-plan.ts";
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
function request(tracks: GestureTracks) {
  return { action: "gesture", tracks, deadlineMs: 10000 } as const satisfies InputParams;
}

it("preserves expiry before the first DOWN even after the recovery contact was announced", async () => {
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  const input = request([
    [
      [0, 320, 810],
      [900, 320, 810],
    ],
  ]);
  const plan = prepareTracks(input, screen, undefined, quantize);
  const result = executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    new AbortController().signal,
    async () => ({
      checkBeforeSend: () => locks.authorize(lockId, "device"),
      async send({ onSubmit, signal }) {
        const progress = new TrackProgress(plan).start(onSubmit());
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

const contact = "contacts [100,[0,10,50]]";
const pair = "contacts [100,[0,10,50],[1,20,50]]";
const complete = [contact, pair, "frame 0 1", "idle", "frame 1 52", "sent"];

function cancelReceipt(lines: string[]) {
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  const plan = prepareTracks(
    {
      ...request([
        [
          [0, 10, 50],
          [50, 20, 50],
        ],
        [
          [0, 20, 50],
          [50, 10, 50],
        ],
      ]),
      endAction: "cancel",
    },
    screen,
    undefined,
    quantize,
  );
  return executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    new AbortController().signal,
    async () => ({
      checkBeforeSend: () => locks.authorize(lockId, "device"),
      async send({ onSubmit, signal }) {
        const receipt = new TouchReceipt(plan, onSubmit());
        for (const line of lines) {
          if (receipt.receive(line) === "terminal") return receipt.progress.finish(line, signal);
        }
        throw Error("Missing terminal");
      },
    }),
  );
}

it("requires final idle and timing for planned Android cancellation", async () => {
  await expect(cancelReceipt(complete)).resolves.toBe(52);
  await expect(cancelReceipt([contact, pair, "frame 0 1", "released"])).rejects.toMatchObject({
    code: "TIMEOUT",
    data: { delivery: "unknown", release: "confirmed" },
  });
  for (const invalid of [
    [pair],
    [contact, "contacts [101,[0,10,50],[1,20,50]]"],
    [contact, pair, "frame 1 1"],
    [contact, pair, "frame 0 1", contact],
    [contact, pair, "frame 0 1", "idle", "sent"],
    [contact, pair, "frame 0 1", "idle", "frame 1 49"],
    [contact, pair, "frame 0 1", "frame 1 52", "sent"],
  ])
    await expect(cancelReceipt(invalid)).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
});

it("requires a final release after the last group even with complete frame times", async () => {
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  const plan = prepareTracks(
    request([
      [
        [0, 10, 10],
        [50, 10, 10],
      ],
      [
        [70, 10, 10],
        [130, 10, 10],
      ],
    ]),
    screen,
    undefined,
    quantize,
  );
  const result = executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    new AbortController().signal,
    async () => ({
      checkBeforeSend: () => locks.authorize(lockId, "device"),
      async send({ onSubmit, signal }) {
        const progress = new TrackProgress(plan).start(onSubmit());
        for (const line of [
          "contacts dtuhid",
          "frame 0 1",
          "idle",
          "frame 1 53",
          "frame 2 75",
          "frame 3 137",
        ])
          progress.receive(line);
        return progress.finish("sent", signal);
      },
    }),
  );
  await expect(result).rejects.toMatchObject({
    code: "PROTOCOL_MISMATCH",
    data: { delivery: "unknown", release: "unknown" },
  });
});
