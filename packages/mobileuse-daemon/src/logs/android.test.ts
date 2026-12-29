import { expect, it } from "vitest";
import { capturedLog } from "../../test/captured-log.ts";
import logcat from "../../test/fixtures/logcat/samples.json" with { type: "json" };
import { LogcatDecoder, parseIdentities } from "./android-logcat.ts";

function decode(...chunks: Buffer[]) {
  const decoder = new LogcatDecoder();
  const records = chunks.flatMap((chunk) => [...decoder.push(chunk)]);
  decoder.finish();
  return records;
}

it("keeps one logcat capture per supported sample API", () => {
  expect(logcat.format).toBe(1);
  expect(logcat.samples.map((sample) => sample.api)).toEqual([24, 26, 37]);
});

it.each(logcat.samples)(
  "decodes LogActivity startup across every API $api byte split",
  (sample) => {
    const { api, pid, uid, start, end, sha256 } = sample;
    const raw = capturedLog(`logcat/api-${api}.bin`, sha256);
    expect(raw.length).toBe(end - start);

    // Demo onCreate writes these three events on the main thread, in order.
    const records = decode(raw);
    const info = capturedLog(`logcat/api-${api}.txt`, sample.identitiesSHA256);
    const snapshot = parseIdentities(info.toString(), new Map());
    const app = "io.github.mimichunterz.mobileuse.demo.logs";
    expect(snapshot.runningPid(app)).toBeUndefined();
    const attributed = structuredClone(records);
    for (const row of attributed) snapshot.identify(row);
    expect(attributed).toMatchObject([
      { app, level: "info", tag: "Login", message: `Console-${pid} info` },
      { app, level: "warn", tag: "Login", message: `Console-${pid} warning` },
      { app, level: "error", tag: "Auth", message: `Console-${pid} error\nsecond line` },
    ]);
    expect(records.map((r) => r.nativeLevel)).toEqual(["I", "W", "E"]);
    let offset = 0;
    for (const row of records) {
      expect(row).toMatchObject({ source: "logcat", buffer: "main", pid, tid: pid, uid });
      // Check that CLI filtering has access to the original sub-millisecond time.
      const seconds = raw.readUInt32LE(offset + 12);
      const nanos = raw.readUInt32LE(offset + 16);
      expect(row.timestamp).toMatch(/\.\d{9}Z$/);
      expect(Date.parse(row.timestamp ?? "")).toBe(seconds * 1000 + Math.floor(nanos / 1e6));
      expect(Number(row.timestamp?.slice(-10, -1))).toBe(nanos);
      offset += raw.readUInt16LE(offset) + raw.readUInt16LE(offset + 2);
    }
    expect(offset).toBe(raw.length);
    for (let i = 0; i <= raw.length; i++) {
      expect(decode(raw.subarray(0, i), raw.subarray(i))).toEqual(records);
    }
    expect(decode(...Array.from(raw.keys(), (i) => raw.subarray(i, i + 1)))).toEqual(records);
    expect(() => decode(raw.subarray(0, -1))).toThrow(/Incomplete binary Logcat record/);
    expect(() => decode(raw, raw.subarray(0, 3))).toThrow(/Incomplete binary Logcat record/);
  },
);

it("yields a ready record before rejecting a corrupted next header", () => {
  const decoder = new LogcatDecoder();
  const data = Buffer.alloc(30);
  data.writeUInt16LE(2);
  data.writeUInt16LE(28, 2);
  const records = decoder.push(Buffer.concat([data, Buffer.alloc(4)]));
  expect(records.next().done).toBe(false);
  expect(() => records.next()).toThrow(/Unsupported Logcat header length/);
});

it("attributes a shared UID only to a live PID with one package on API 24", () => {
  const { identify } = parseIdentities(
    ` 1176  1000 system_server
 1420  1000 com.android.settings
  *PERS* UID 1000 ProcessRecord{ef8b3d5 1176:system/1000}
    packageList={android, com.android.providers.settings, com.android.server.telecom, com.android.location.fused}
  *APP* UID 1000 ProcessRecord{1888f8c 1420:com.android.settings/1000}
    packageList={com.android.settings}
  Package [android] (dbb0558):
    userId=1000
  Package [com.android.settings] (b783722):
    userId=1000`,
    new Map(),
  );
  function record(pid: number, uid: number) {
    const row = { source: "logcat" as const, message: "", pid, uid };
    identify(row);
    return row;
  }
  expect(record(1420, 1000)).toMatchObject({ app: "com.android.settings" });
  expect(record(1176, 1000)).toMatchObject({ process: "system_server" });
  expect(record(1176, 1000)).not.toHaveProperty("app");
  expect(record(1420, 101000)).not.toHaveProperty("app");
  expect(record(9999, 1000)).not.toHaveProperty("app");
});

it.each(["<pre-initialized>", "zygote", "zygote64"])(
  "resolves the first log while ps still shows %s for an app UID",
  (placeholder) => {
    const app = "io.github.mimichunterz.mobileuse.demo.logs";
    const { identify } = parseIdentities(
      ` 5833 10237 ${placeholder}
  *APP* UID 10237 ProcessRecord{d277f7f 5833:${app}/u0a237}
    packageList={${app}}
package:${app} uid:10237`,
      new Map(),
    );
    const row = { source: "logcat" as const, message: "", pid: 5833, uid: 10237 };
    identify(row);
    expect(row).toMatchObject({ process: app, app });
  },
);

it("retains the process name of the real system zygote", () => {
  const { identify } = parseIdentities(" 430 0 zygote64", new Map());
  const row = { source: "logcat" as const, message: "", pid: 430, uid: 0 };
  identify(row);
  expect(row).toMatchObject({ process: "zygote64" });
});

it("allows another package to use the launch target's process name", () => {
  const app = "dev.mobileuse.cr115.sameprocess";
  const other = `${app}.debug`;
  const ps = ` 3630 10239 ${app}`;
  const managed = `  *APP* UID 10239 ProcessRecord{6f4e9ba 3630:${app}/u0a239}
    packageList={${other}}`;
  const packages = `package:${app} uid:10238
package:${other} uid:10239`;
  for (const evidence of [managed, packages]) {
    const { runningPid } = parseIdentities(`${ps}\n${evidence}`, new Map());
    expect(runningPid(app)).toBeUndefined();
    expect(runningPid(other)).toBe(3630);
  }
});

it("keeps a tag truncated by API 37 logd before its NUL terminator", () => {
  const { pid, start, end, sha256 } = logcat.truncatedTag;
  const raw = capturedLog("logcat/api-37-truncated.bin", sha256);
  expect(raw.length).toBe(end - start);
  expect(raw.subarray(28).includes(0)).toBe(false);
  const tag = "MU115LongTag-".padEnd(4067, "X");
  expect(decode(raw)).toMatchObject([{ pid, level: "error", tag, message: "" }]);
});

it("retains LogActivity's startup failure in the crash buffer", () => {
  const { pid, uid, sha256 } = logcat.crash;
  const rows = decode(capturedLog("logcat/api-37-crash.bin", sha256));
  expect(rows).toMatchObject([
    {
      pid,
      uid,
      source: "logcat",
      buffer: "crash",
      level: "error",
      nativeLevel: "E",
      tag: "AndroidRuntime",
      message: expect.stringContaining(`Console-${pid} startup failure`),
    },
  ]);
  expect(rows[0]?.message).toContain("FATAL EXCEPTION: main");
});
