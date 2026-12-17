import { afterEach, expect, it, vi } from "vitest";
import { captureFlutterTree } from "./wait.ts";

const failure = (code: string, message: string) => ({
  code: 3,
  stdout: JSON.stringify({ ok: false, error: { code, message } }),
});
const message = "Flutter snapshot channel not ready";
const pending = failure("NOT_FOUND", message);

afterEach(() => {
  vi.useRealTimers();
});

it("uses the first successful tree without capturing another snapshot", async () => {
  vi.useFakeTimers();
  const read = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockReturnValueOnce({ code: 0, stdout: "snapshotId: snap_01" });
  const result = captureFlutterTree(read);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(300);
  await expect(result).resolves.toBe("snapshotId: snap_01");
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([failure("NOT_FOUND", "Unknown app"), failure("INTERNAL", message)])(
  "fails immediately for $stdout",
  async (error) => {
    const read = vi.fn(() => error);
    await expect(captureFlutterTree(read)).rejects.toThrow(error.stdout);
    expect(read).toHaveBeenCalledTimes(1);
  },
);

it("stops retrying after 25 seconds and limits the final CLI request", async () => {
  vi.useFakeTimers();
  const read = vi.fn(() => pending);
  const result = expect(captureFlutterTree(read)).rejects.toThrow("not ready after 25s");
  await vi.advanceTimersByTimeAsync(25_000);
  await result;
  expect(read).toHaveBeenLastCalledWith(100);
});
