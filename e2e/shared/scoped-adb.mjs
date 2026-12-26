#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const {
  MOBILEUSE_E2E_REAL_ADB: executable,
  MOBILEUSE_E2E_SCOPED_DEVICE: serial,
  MOBILEUSE_E2E_SCOPED_APP: app,
} = process.env;
assert(executable, "Incomplete scoped adb settings");
const args = process.argv.slice(2);
const adb = (...argv) => execFileSync(executable, argv, { encoding: "utf8" });
const readVersion =
  args[0] === "-t" && args.slice(2).join(" ") === "shell getprop ro.build.version.release";

function targetSocket(app) {
  try {
    const pid = adb("-s", serial, "shell", "pidof", app).trim();
    return /^\d+$/.test(pid) ? `@mobileuse_${pid}` : undefined;
  } catch (error) {
    if (error.status === 1) return undefined; // The fixture is not running.
    throw error;
  }
}

if (args.join(" ") === "track-devices -l" || args.join(" ") === "forward --list") {
  process.execve(executable, [executable, ...args], process.env);
} else if (!serial || !app) {
  // iOS-only sessions may discover devices but never open or sweep Android forwards.
  const command = args.slice(2).join(" ");
  if (readVersion) {
    process.execve(executable, [executable, ...args], process.env);
  }
  assert(command === "shell cat /proc/net/unix", "Android command in iOS-only session");
} else if (readVersion || (args[2] === "shell" && args[3] === "-T")) {
  const selected = args[0] === "-t" ? adb("-t", args[1], "get-serialno").trim() : args[1];
  assert(
    (args[0] === "-s" || args[0] === "-t") && selected === serial,
    "Unexpected Android device",
  );
  // Preserve the bidirectional pipes and cancellation of the real input process.
  process.execve(executable, [executable, ...args], process.env);
} else {
  assert(
    args[0] === "-s" && args[1] === serial,
    "Refusing adb outside the selected fixture device",
  );
  const command = args.slice(2);
  const apps = app.split(" ");
  if (command.join(" ") === "shell cat /proc/net/unix") {
    const sockets = new Set(apps.map(targetSocket).filter(Boolean));
    if (sockets.size) {
      const rows = adb(...args)
        .split("\n")
        .filter((line) => sockets.has(line.trim().split(/\s+/).at(-1)));
      if (rows.length) process.stdout.write(`${rows.join("\n")}\n`);
    }
  } else if (
    command[0] === "forward" ||
    (command[0] === "shell" &&
      command[1] === "pm" &&
      command[2] === "path" &&
      apps.includes(command[3])) ||
    (command[0] === "shell" && command[1] === "stat")
  ) {
    process.execve(executable, [executable, ...args], process.env);
  } else {
    throw new Error(`Unexpected fixture adb command: ${command.join(" ")}`);
  }
}
