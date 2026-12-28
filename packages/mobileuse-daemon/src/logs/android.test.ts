import { expect, it } from "vitest";
import { decodeLogcat, parseIdentities } from "./android.ts";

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
  const header = Buffer.from("e40f1c00310e0000310e000024b7306b24084f0c00000000d0070000", "hex");
  const tag = "MU115LongTag-".padEnd(header.readUInt16LE(0) - 1, "X");
  const data = Buffer.from(`\x06${tag}`);
  expect(decodeLogcat(header, data)).toMatchObject({ pid: 3633, level: "error", tag, message: "" });
});
