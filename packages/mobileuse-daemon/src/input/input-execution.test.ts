import { getEventListeners } from "node:events";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { executeInput } from "./input-execution.ts";

it.each(["preparing", "submitted", "observing"])(
  "uses the session disconnect only for the active send phase (%s)",
  async (phase) => {
    const locks = new LockManager();
    const { lockId } = locks.acquire("device");
    const session = new AbortController();
    const disconnect = () => session.abort(new RpcProtocolError("DISCONNECTED", "session ended"));
    const checkOnDisconnect = vi.fn(() => {
      throw new RpcProtocolError("STALE_REF", "target no longer available");
    });
    const result = executeInput(
      locks,
      { lock: lockId, deadlineMs: Date.now() + 5000 },
      5000,
      new AbortController().signal,
      async ({ signal }) => ({
        sessionSignal: session.signal,
        checkOnDisconnect,
        checkBeforeSend() {},
        async send(options) {
          if (phase === "preparing") disconnect();
          signal.throwIfAborted();
          const input = options.onSubmit();
          input.report({ delivery: "unknown", release: "confirmed", completedTaps: 1 });
          if (phase === "submitted") disconnect();
          signal.throwIfAborted();
          input.report({ delivery: "sent" });
          return "sent";
        },
        async afterSend(receipt) {
          expect(getEventListeners(session.signal, "abort")).toHaveLength(0);
          disconnect();
          signal.throwIfAborted();
          return receipt;
        },
      }),
    );
    if (phase === "observing") await expect(result).resolves.toBe("sent");
    else if (phase === "preparing")
      await expect(result).rejects.toMatchObject({
        code: "STALE_REF",
        data: { delivery: "not_sent" },
      });
    else
      await expect(result).rejects.toMatchObject({
        code: "DISCONNECTED",
        data: { delivery: "unknown", release: "confirmed", completedTaps: 1 },
      });
    expect(checkOnDisconnect).toHaveBeenCalledTimes(phase === "preparing" ? 1 : 0);
    expect(getEventListeners(session.signal, "abort")).toHaveLength(0);
  },
);

it("ends the caller's wait before an interrupted backend releases its queue position", async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  const session = new AbortController();
  const started = Promise.withResolvers<void>();
  const cleaned = Promise.withResolvers<void>();
  const signal = new AbortController().signal;
  const first = executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    signal,
    async () => ({
      sessionSignal: session.signal,
      checkBeforeSend() {},
      async send(options) {
        options.onSubmit().report({ delivery: "unknown", release: "unknown" });
        started.resolve();
        await cleaned.promise;
        options.signal.throwIfAborted();
      },
    }),
  );
  await started.promise;
  const next = vi.fn(async () => "ready");
  const queued = locks.enqueueLocked({ lock: lockId }, signal, next);
  const interrupted = expect(first).rejects.toMatchObject({
    code: "TIMEOUT",
    data: { delivery: "unknown", release: "unknown" },
  });
  await vi.advanceTimersByTimeAsync(5100);
  await interrupted;
  expect(getEventListeners(session.signal, "abort")).toHaveLength(0);
  expect(next).not.toHaveBeenCalled();
  cleaned.resolve();
  await expect(queued).resolves.toBe("ready");
  expect(next).toHaveBeenCalledTimes(1);
});
