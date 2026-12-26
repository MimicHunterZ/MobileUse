import { expect, it } from "vitest";
import { decodeIos } from "./ios.ts";
import { watchLogCommand } from "./stream.ts";
import type { LogCommand } from "./types.ts";

const writer: LogCommand = {
  platform: "ios",
  command: process.execPath,
  args: [
    "-e",
    `
    console.log(JSON.stringify({
      eventType:"logEvent",processID:process.pid,messageType:"Info",
      timestamp:new Date().toISOString(),eventMessage:"running"
    }));
    setTimeout(()=>{},15000);
  `,
  ],
};

it("reaps a streaming process and drains its pipes after an explicit IPC disconnect", async () => {
  const started = Promise.withResolvers<number>();
  const decoder = decodeIos(({ pid }) => started.resolve(pid), started.reject);
  const stream = watchLogCommand(writer, decoder);
  try {
    const [pid] = await Promise.all([started.promise, stream.canProbe]);
    expect(process.kill(pid, 0)).toBe(true);
    stream.close();
    stream.close();
    await stream.closed;
    expect(() => process.kill(pid, 0)).toThrow();
  } finally {
    stream.close();
  }
});

it("handles a stop request before simulator output arrives", async () => {
  const stream = watchLogCommand(
    writer,
    decodeIos(
      () => {},
      () => {},
    ),
  );
  stream.close();
  const [startup, closed] = await Promise.allSettled([stream.canProbe, stream.closed]);
  expect(startup.status).toBe("rejected");
  expect(closed.status).toBe("fulfilled");
});

it("reports failure to start a platform command", async () => {
  const stream = watchLogCommand(
    { platform: "android", command: "mobileuse-missing-log-program", args: [] },
    decodeIos(
      () => {},
      () => {},
    ),
  );
  const [startup, closed] = await Promise.allSettled([stream.canProbe, stream.closed]);
  expect(startup.status).toBe("rejected");
  expect(closed.status).toBe("rejected");
  if (closed.status === "rejected")
    expect(String(closed.reason)).toContain("mobileuse-missing-log-program");
});
