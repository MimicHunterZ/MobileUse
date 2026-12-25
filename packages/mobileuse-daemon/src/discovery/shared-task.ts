import { addAbortListener } from "node:events";

interface Task<T> {
  controller: AbortController;
  waiters: Set<PromiseWithResolvers<T>>;
}

/** Coalesce work by key while at least one caller still needs it. */
export class SharedTasks<K, T> {
  private readonly current = new Map<K, Task<T>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly shutdown = new AbortController();

  public async run(
    key: K,
    signal: AbortSignal,
    start: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const waiting = AbortSignal.any([signal, this.shutdown.signal]);
    waiting.throwIfAborted();
    const task = this.current.get(key) ?? this.create(key, start);
    const waiter = Promise.withResolvers<T>();
    task.waiters.add(waiter);
    using _cancel = addAbortListener(waiting, () => {
      task.waiters.delete(waiter);
      waiter.reject(waiting.reason);
      if (task.waiters.size === 0 && this.current.get(key) === task) {
        // A retry may start synchronously from an abort listener.
        this.current.delete(key);
        task.controller.abort(waiting.reason);
      }
    });
    return await waiter.promise;
  }

  public async stop(): Promise<void> {
    this.shutdown.abort();
    // Detached tasks can still be reaping their child processes.
    await Promise.all(this.pending);
  }

  private create(key: K, start: (signal: AbortSignal) => Promise<T>): Task<T> {
    const task: Task<T> = { controller: new AbortController(), waiters: new Set() };
    this.current.set(key, task);
    // Install the first waiter and its cancellation handler before starting work.
    const done = Promise.resolve().then(async () => {
      try {
        task.controller.signal.throwIfAborted();
        const result = await start(task.controller.signal);
        for (const waiter of task.waiters) waiter.resolve(result);
      } catch (error) {
        for (const waiter of task.waiters) waiter.reject(error);
      } finally {
        if (this.current.get(key) === task) this.current.delete(key);
        this.pending.delete(done);
      }
    });
    this.pending.add(done);
    return task;
  }
}
