import { expect, it, vi } from "vitest";
import { SharedTasks } from "./shared-task.ts";

it("shares the work but not the cancellation of individual waiters", async () => {
  const tasks = new SharedTasks<string, number>();
  const started = Promise.withResolvers<AbortSignal>();
  const work = Promise.withResolvers<number>();
  const start = vi.fn((signal: AbortSignal) => {
    started.resolve(signal);
    return work.promise;
  });
  const one = new AbortController();
  const two = new AbortController();
  const a = tasks.run("device", one.signal, start);
  const b = tasks.run("device", two.signal, start);
  const active = await started.promise;
  const reason = new Error("cancel one");
  one.abort(reason);
  await expect(a).rejects.toBe(reason);
  expect(active.aborted).toBe(false);
  work.resolve(42);
  await expect(b).resolves.toBe(42);
  expect(start).toHaveBeenCalledTimes(1);
  await expect(tasks.run("device", two.signal, async () => 43)).resolves.toBe(43);
});

it("detaches before a synchronous retry from the last cancellation and ignores late cleanup", async () => {
  const tasks = new SharedTasks<string, number>();
  const old = Promise.withResolvers<number>();
  const replacement = Promise.withResolvers<number>();
  const started = Promise.withResolvers<AbortSignal>();
  const controller = new AbortController();
  const next = new AbortController();
  const first = tasks.run("key", controller.signal, (signal) => {
    started.resolve(signal);
    return old.promise;
  });
  const active = await started.promise;
  const reason = new Error("first command expired");
  const retry = Promise.withResolvers<number>();
  active.addEventListener("abort", () => {
    retry.resolve(tasks.run("key", next.signal, () => replacement.promise));
  });
  controller.abort(reason);
  expect(active.reason).toBe(reason);
  await expect(first).rejects.toBe(reason);
  old.reject(new Error("late failure"));
  await old.promise.catch(() => {});
  const joined = tasks.run("key", next.signal, async () => -1);
  replacement.resolve(42);
  await expect(Promise.all([retry.promise, joined])).resolves.toEqual([42, 42]);
});

it("never starts pre-cancelled work and releases a failed key", async () => {
  const tasks = new SharedTasks<string, number>();
  const controller = new AbortController();
  const start = vi.fn(async () => 42);
  const pending = tasks.run("key", controller.signal, start);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
  await expect(tasks.run("key", controller.signal, start)).rejects.toBe(controller.signal.reason);
  expect(start).not.toHaveBeenCalled();

  const { signal } = new AbortController();
  const failure = new Error("synchronous failure");
  await expect(
    tasks.run("key", signal, () => {
      throw failure;
    }),
  ).rejects.toBe(failure);
  await expect(tasks.run("key", signal, start)).resolves.toBe(42);
});

it("stops all keys and waits for previously cancelled work to finish", async () => {
  const tasks = new SharedTasks<string, void>();
  const cancelled = new AbortController();
  const other = new AbortController();
  const cleanup = Promise.withResolvers<void>();
  const started = Promise.withResolvers<AbortSignal>();
  const a = tasks.run("A", cancelled.signal, () => cleanup.promise);
  const b = tasks.run("B", other.signal, async (signal) => {
    started.resolve(signal);
    await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
  });
  const active = await started.promise;
  cancelled.abort();
  await expect(a).rejects.toBe(cancelled.signal.reason);
  const stopped = vi.fn();
  const stop = tasks.stop().then(stopped);
  await expect(b).rejects.toBe(active.reason);
  expect(active.aborted).toBe(true);
  await expect(tasks.run("C", other.signal, async () => {})).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(stopped).not.toHaveBeenCalled();
  cleanup.resolve();
  await stop;
  expect(stopped).toHaveBeenCalledOnce();
});
