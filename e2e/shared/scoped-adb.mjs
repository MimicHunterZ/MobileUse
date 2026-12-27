#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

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

function targetSocket() {
  try {
    const pid = adb("-s", serial, "shell", "pidof", app).trim();
    return /^\d+$/.test(pid) ? `mobileuse_${pid}` : undefined;
  } catch (error) {
    if (error.status === 1) return undefined; // The fixture is not running.
    throw error;
  }
}

async function relayGesture(gate) {
  const phase = readFileSync(gate, "utf8");
  const child = spawn(executable, args, {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  let ready = false;
  async function forward() {
    const delayed = [];
    for await (const chunk of process.stdin) {
      if (phase === "continue" && ready) delayed.push(chunk);
      else child.stdin.write(chunk);
    }
    if (delayed.length) {
      const command = Buffer.concat(delayed);
      assert(command.toString().startsWith("continue "));
      child.stdin.write(command);
      await sleep(300);
    }
    child.stdin.end();
  }
  const closed = forward();
  for await (const line of createInterface({ input: child.stdout })) {
    if (line === "ready") ready = true;
    if (phase === "continue" && (line === "sent" || line === "expired")) writeFileSync(gate, line);
    if (phase === "in-flight" && line === "sent") {
      writeFileSync(gate, "paused");
      await closed;
    }
    process.stdout.write(`${line}\n`);
    if (line !== phase || !existsSync(gate)) continue;
    writeFileSync(gate, "paused");
    while (existsSync(gate)) await sleep(10);
  }
  process.exitCode = (await exit)[0] ?? 1;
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
  const gate = `${process.env.MOBILEUSE_HOME}/gesture-pause`;
  if (args.at(-1).endsWith("app_process / MobileUseGesture") && existsSync(gate)) {
    await relayGesture(gate);
  } else {
    process.execve(executable, [executable, ...args], process.env);
  }
} else {
  assert(
    args[0] === "-s" && args[1] === serial,
    "Refusing adb outside the selected fixture device",
  );
  const command = args.slice(2);
  if (command.join(" ") === "shell cat /proc/net/unix") {
    const socket = targetSocket();
    if (socket) {
      const rows = adb(...args)
        .split("\n")
        .filter((line) => line.trim().split(/\s+/).at(-1) === `@${socket}`);
      if (rows.length) process.stdout.write(`${rows.join("\n")}\n`);
    }
  } else if (
    command[0] === "forward" ||
    (command[0] === "shell" &&
      command[1] === "pm" &&
      command[2] === "path" &&
      command[3] === app) ||
    (command[0] === "shell" && command[1] === "stat")
  ) {
    process.execve(executable, [executable, ...args], process.env);
  } else {
    throw new Error(`Unexpected fixture adb command: ${command.join(" ")}`);
  }
}
