#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const {
  MUSE_E2E_REAL_ADB: executable,
  MUSE_E2E_SCOPED_DEVICE: serial,
  MUSE_E2E_SCOPED_APP: app,
  MUSE_E2E_SCOPED_PORTS: ports,
} = process.env;
assert(executable && serial && app && ports, "Incomplete scoped adb settings");
const args = process.argv.slice(2);
const adb = (...argv) => execFileSync(executable, argv, { encoding: "utf8" });
const localPort = /^tcp:([1-9][0-9]*)$/;

function ownedForwards() {
  return adb("forward", "--list")
    .split("\n")
    .filter((line) => {
      const [device, local, remote] = line.trim().split(/\s+/);
      const port = localPort.exec(local ?? "")?.[1];
      if (device !== serial || !port || !remote) return false;
      const lease = join(ports, port);
      return existsSync(lease) && readFileSync(lease, "utf8") === remote;
    });
}

function targetSocket() {
  try {
    const pid = adb("-s", serial, "shell", "pidof", app).trim();
    return /^\d+$/.test(pid) ? `mobileuse_${pid}` : undefined;
  } catch (error) {
    if (error.status === 1) return undefined; // The fixture is not running.
    throw error;
  }
}

if (args.join(" ") === "track-devices -l") {
  // Keep the real adb watcher; reads/mutations for other serials are not forwarded below.
  const watch = spawn(executable, args, { stdio: "inherit" });
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => watch.kill(signal));
  process.exitCode = await new Promise((resolve, reject) => {
    watch.once("error", reject);
    watch.once("exit", (code) => resolve(code ?? 0));
  });
} else if (args.join(" ") === "forward --list") {
  // A fresh daemon sweeps stale MobileUse ports on startup and shutdown. Show it only its own.
  const rows = ownedForwards();
  if (rows.length) process.stdout.write(`${rows.join("\n")}\n`);
} else {
  assert(
    args[0] === "-s" && args[1] === serial,
    "Refusing adb outside the selected fixture device",
  );
  const command = args.slice(2);
  if (command.join(" ") === "shell getprop ro.build.version.release") {
    process.stdout.write(adb(...args));
  } else if (command.join(" ") === "shell cat /proc/net/unix") {
    const socket = targetSocket();
    if (socket) {
      const rows = adb(...args)
        .split("\n")
        .filter((line) => line.trim().split(/\s+/).at(-1) === `@${socket}`);
      if (rows.length) process.stdout.write(`${rows.join("\n")}\n`);
    }
  } else if (command.length === 3 && command[0] === "forward" && command[1] === "tcp:0") {
    assert(
      command[2] === `localabstract:${targetSocket()}` &&
        /^localabstract:mobileuse_\d+$/.test(command[2]),
    );
    const port = adb(...args).trim();
    assert(/^[1-9][0-9]*$/.test(port), "Expected adb to allocate a local port");
    writeFileSync(join(ports, port), command[2]);
    process.stdout.write(`${port}\n`);
  } else if (command.length === 3 && command[0] === "forward" && command[1] === "--remove") {
    if (ownedForwards().some((row) => row.trim().split(/\s+/)[1] === command[2])) {
      process.stdout.write(adb(...args));
    }
  } else {
    throw new Error(`Unexpected fixture adb command: ${command.join(" ")}`);
  }
}
