import { getEventListeners } from "node:events";
import { expect, it, vi } from "vitest";
import { skipCommentAt } from "./comments.ts";
import { pendingReply } from "./pending.ts";

it.each(["Swift", "Kotlin", "Dart"])(
  "skips nested %s comments and stops at the next token",
  (language) => {
    const input = "x/* outer /* nested */ end */value";
    expect(skipCommentAt(input, 1, language)).toEqual(input.indexOf("value"));
    expect(skipCommentAt("// line\r\nnext", 0, language)).toBe(7);
    expect(skipCommentAt("/ 2", 0, language)).toBeUndefined();
    expect(() => skipCommentAt("/* outer /* inner */", 0, language)).toThrow(
      expect.objectContaining({
        code: "COMPILE_ERROR",
        message: `Unterminated ${language} comment`,
      }),
    );
  },
);

it.each(["resolve", "reject"] as const)(
  "removes cancellation before a same-turn %s is observed",
  async (settle) => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const reply = pendingReply<string>(controller.signal, cancel);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);
    reply[settle]("response");
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort();
    if (settle === "resolve") await expect(reply.promise).resolves.toBe("response");
    else await expect(reply.promise).rejects.toBe("response");
    expect(cancel).not.toHaveBeenCalled();
  },
);

it("cancels once and ignores a late reply even when cancellation closes the channel synchronously", async () => {
  const controller = new AbortController();
  const reason = new Error("lost session");
  const cancel = vi.fn(() => reply.reject(new Error("closed")));
  const reply = pendingReply<string>(controller.signal, cancel);
  controller.abort(reason);
  controller.abort();
  reply.resolve("late");
  await expect(reply.promise).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});
