import { addAbortListener } from "node:events";

// A reply and cancellation can arrive in the same turn. Unsubscribe before notifying the caller.
export function pendingReply<T>(
  signal: AbortSignal,
  cancel: (() => void) | undefined,
): PromiseWithResolvers<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const listener = addAbortListener(signal, () => {
    reject(signal.reason);
    cancel?.();
  });
  return {
    promise,
    resolve(value) {
      listener[Symbol.dispose]();
      resolve(value);
    },
    reject(error) {
      listener[Symbol.dispose]();
      reject(error);
    },
  };
}
