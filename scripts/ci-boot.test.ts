import { afterEach, expect, it, vi } from "vitest";
import { watchBackBoard } from "./ci-boot.ts";

afterEach(() => {
  vi.useRealTimers();
});

const backboard = "[2026-12-27 07:55:27 +0000] Status=1, isTerminal=NO, Elapsed=00:05.";

it("reports a single stall after a minute without BackBoard progress", () => {
  vi.useFakeTimers();
  const stalled = vi.fn();
  const watch = watchBackBoard(stalled);
  watch.line(backboard);
  watch.line("\tWaiting on BackBoard");
  vi.advanceTimersByTime(59_999);
  expect(stalled).not.toHaveBeenCalled();
  watch.line(backboard);
  watch.line("Waiting on BackBoard");
  vi.advanceTimersByTime(1);
  expect(stalled).toHaveBeenCalledOnce();
  watch.line("Waiting on BackBoard");
  vi.advanceTimersByTime(90_000);
  expect(stalled).toHaveBeenCalledOnce();
  watch.stop();
});

it.each([
  "Waiting on Data Migration",
  "Status=2, isTerminal=NO",
  "Status=4294967295, isTerminal=YES",
  "close",
])("does not report a stall after %s", (progress) => {
  vi.useFakeTimers();
  const stalled = vi.fn();
  const watch = watchBackBoard(stalled);
  watch.line("Waiting on BackBoard");
  watch.line(backboard);
  vi.advanceTimersByTime(60_000);
  expect(stalled).not.toHaveBeenCalled();
  watch.line("Waiting on BackBoard");
  vi.advanceTimersByTime(14_000);
  if (progress === "close") watch.stop();
  else watch.line(progress);
  vi.advanceTimersByTime(150_000);
  expect(stalled).not.toHaveBeenCalled();
});
