#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { writeReview } from "../../../../e2e/review.mjs";
import { checkSnapshotView } from "../../../../e2e/snapshot.ts";

const usage = `Usage: node .agents/skills/mobileuse-android-demo-review/scripts/generate_report.mjs [options]

Options:
  --device <id>       Android device or emulator (auto-detect one online device)
  --repo <path>       MobileUse repository root (default: current directory)
  --output <file>     Output HTML path (default: e2e/mobileuse-android-demo-review.html)
  --cases <ids>       Select cases (default output: e2e/build/mobileuse-android-demo-review.html)
  --skip-build        Reuse the existing CLI bundle and debug APK
  --help              Show this help
`;

function parseArgs(argv) {
  const options = { repo: process.cwd(), cases: null, skipBuild: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help") {
      console.log(usage);
      process.exit(0);
    }
    if (arg === "--skip-build") {
      options.skipBuild = true;
      continue;
    }
    if (!["--device", "--repo", "--output", "--cases"].includes(arg)) {
      throw new Error(`Unknown option: ${arg}\n\n${usage}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    options[arg.slice(2)] = value;
    index += 1;
  }
  options.output ??= options.cases
    ? "e2e/build/mobileuse-android-demo-review.html"
    : "e2e/mobileuse-android-demo-review.html";
  options.repo = resolve(options.repo);
  options.output = resolve(options.repo, options.output);
  options.cases =
    options.cases
      ?.split(",")
      .map((id) => id.trim())
      .filter(Boolean) ?? null;
  return options;
}

function run(file, args, cwd, env = process.env, encoding = "utf8") {
  return execFileSync(file, args, { cwd, env, encoding, maxBuffer: 64 * 1024 * 1024 });
}

function runJson(cli, args, repo, env) {
  const response = JSON.parse(run("node", [cli, ...args, "--format", "json"], repo, env));
  if (!response.ok) throw new Error(`${response.error.code}: ${response.error.message}`);
  return response;
}

function adb(device, ...args) {
  return run("adb", ["-s", device, ...args], process.cwd());
}

function selectDevice(requested) {
  if (requested) return requested;
  const online = run("adb", ["devices"], process.cwd())
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === "device")
    .map((parts) => parts[0]);
  if (online.length !== 1) {
    throw new Error(`Pass --device; expected one online device, found: ${online.join(", ")}`);
  }
  return online[0];
}

function decodeKotlinString(value) {
  return JSON.parse(`"${value}"`);
}

function readCases(path) {
  const source = readFileSync(path, "utf8");
  const pattern =
    /DemoCase\("((?:\\.|[^"\\])*)",\s*"((?:\\.|[^"\\])*)",\s*"((?:\\.|[^"\\])*)",\s*"((?:\\.|[^"\\])*)"\)/g;
  const cases = [...source.matchAll(pattern)].map((match) => ({
    id: decodeKotlinString(match[1]),
    title: decodeKotlinString(match[2]),
    group: decodeKotlinString(match[3]),
    expected: decodeKotlinString(match[4]),
  }));
  if (cases.length === 0) throw new Error(`No DemoCase entries found in ${path}`);
  return cases;
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
const flatten = (nodes) => nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);

function findNode(data, text) {
  const node = flatten(data.tree).find((item) => item.text === text);
  if (!node) throw new Error(`Missing node: ${text}`);
  return node;
}

function tapNode(device, node) {
  const x = Math.round(node.bounds.x + node.bounds.width / 2);
  const y = Math.round(node.bounds.y + node.bounds.height / 2);
  adb(device, "shell", "input", "tap", String(x), String(y));
}

function requireVisibleText(capture, text, present = true) {
  const found = flatten(capture.full.tree).some((node) => node.text === text);
  if (found !== present) {
    throw new Error(
      `${present ? "Expected" : "Unexpected"} visible text: ${text} in ${capture.key}`,
    );
  }
}

function requireCount(capture, count) {
  requireVisibleText(capture, `底层点击次数：${count}`);
}

function requireBlockedPage(capture, blocked) {
  const data = capture.full;
  const page = data.pages.find((item) => item.simpleName === "CaseScenarioActivity");
  const root = page && flatten(data.tree).find((node) => node.id === page.rootId);
  if (!root || (root.visibility?.kind === "blocked") !== blocked) {
    throw new Error(`Activity blocked state mismatch in ${capture.key}`);
  }
}

function startCase(device, appId, caseId) {
  adb(device, "shell", "am", "force-stop", appId);
  adb(
    device,
    "shell",
    "am",
    "start",
    "-W",
    "--activity-clear-task",
    "-n",
    `${appId}/.debug.CaseScenarioActivity`,
    "--es",
    "case_id",
    caseId,
  );
}

async function captureAll(options) {
  const { repo, output } = options;
  const cli = join(repo, "packages/cli/dist/bin.mjs");
  const apk = join(repo, "sdk/android/demo-app/build/outputs/apk/debug/demo-app-debug.apk");
  const appId = "io.github.mimichunterz.mobileuse.demo";
  const device = selectDevice(options.device);
  const allCases = readCases(
    join(
      repo,
      "sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt",
    ),
  );
  const cases = options.cases
    ? allCases.filter((item) => options.cases.includes(item.id))
    : allCases;
  if (cases.length !== (options.cases?.length ?? allCases.length))
    throw new Error("One or more requested case IDs do not exist");
  if (!options.skipBuild) {
    console.log("Building CLI and Android demo APK...");
    run("pnpm", ["run", "build"], repo);
    run("./gradlew", [":demo-app:assembleDebug"], join(repo, "sdk/android"));
  }
  // Android may restore the foreground catalog after replacing the APK.
  adb(device, "shell", "am", "force-stop", appId);
  run("adb", ["-s", device, "install", "-r", apk], repo);

  const lock = runJson(
    cli,
    ["lock", "--device", device, "--note", "capture Android demo review"],
    repo,
    process.env,
  );
  const lockId = lock.data.lockId;
  const env = { ...process.env, MUSE_LOCK: lockId };
  const readTree = () => {
    const yaml = run("node", [cli, "tree", "--format", "yaml", "--app", appId], repo, env);
    const { snapshotPath } = parse(yaml);
    const full = JSON.parse(readFileSync(snapshotPath, "utf8"));
    return { yaml, full };
  };

  async function captureCase(item) {
    startCase(device, appId, item.id);
    for (let attempt = 0; attempt < 24; attempt++) {
      const { apps } = runJson(cli, ["apps", "-d", device], repo, env).data;
      if (apps.some((app) => app.appId === appId)) break;
      await sleep(250);
    }
    await sleep(700);
    item.states = [];
    function capture(label, expected = item.expected) {
      const { full, yaml } = readTree();
      const key = item.states.length ? `${item.id}-${item.states.length}` : item.id;
      if (
        !full.pages?.some((page) => page.simpleName === "CaseScenarioActivity") ||
        !flatten(full.tree).some((node) => node.text?.includes(item.id))
      ) {
        throw new Error(`Unexpected page for ${key}`);
      }
      const png = run(
        "adb",
        ["-s", device, "exec-out", "screencap", "-p"],
        repo,
        env,
        null,
      ).toString("base64");
      const state = { key, label, expected, full, yaml, png };
      item.states.push(state);
      return state;
    }
    const tap = async (full, text, delay) => {
      tapNode(device, findNode(full, text));
      await sleep(delay);
    };

    let state = capture("初始页面");
    if (item.id !== "A30" && item.id !== "A31") return;
    const compose = item.id === "A31";
    if (compose) {
      await tap(state.full, "打开 Compose Popup", 400);
      state = capture(
        "打开 Popup",
        "Popup 菜单项可见，底层点击次数为 0，Activity 标记为 blocked。",
      );
      requireVisibleText(state, "Popup 菜单项");
      requireCount(state, 0);
      requireBlockedPage(state, true);
      await tap(state.full, "Popup 菜单项", 300);
      state = capture("选择菜单项", "选择菜单项后 Popup 关闭，底层点击次数仍为 0。");
      requireVisibleText(state, "Popup 菜单项", false);
      requireCount(state, 0);
      requireBlockedPage(state, false);
    }

    const dialog = compose ? "Compose Dialog" : "原生 Dialog";
    await tap(state.full, compose ? "打开 Compose Dialog" : "打开原生 Dialog", 800);
    state = capture("打开 Dialog", `${dialog} 已显示，底层点击次数为 0，Activity 标记为 blocked。`);
    requireVisibleText(state, dialog);
    requireCount(state, 0);
    requireBlockedPage(state, true);
    await tap(state.full, "点击底层按钮", 300);
    state = capture("点击底层", "点击底层按钮后，点击次数仍为 0，Dialog 保持显示。");
    requireVisibleText(state, dialog);
    requireCount(state, 0);
    requireBlockedPage(state, true);
    await tap(state.full, "关闭弹窗", 450);
    const closed = readTree();
    checkSnapshotView(parse(closed.yaml), [], closed.full);
    await tap(closed.full, "点击底层按钮", 250);
    state = capture(
      "关闭后再点击",
      "关闭 Dialog 后点击底层按钮，计数更新为 1，Activity 恢复响应。",
    );
    requireCount(state, 1);
    requireBlockedPage(state, false);
  }
  try {
    for (const item of cases) {
      await captureCase(item);
      console.log(`Captured ${item.id} ${item.title} (${item.states.length})`);
    }
    await writeReview(output, {
      title: "Android UI 快照验收",
      device,
      api: adb(device, "shell", "getprop", "ro.build.version.sdk").trim(),
      cases,
    });
  } finally {
    try {
      adb(device, "shell", "am", "force-stop", appId);
      adb(device, "shell", "am", "start", "-W", "-n", `${appId}/.debug.CaseCatalogActivity`);
    } finally {
      try {
        runJson(cli, ["unlock"], repo, env);
      } catch (error) {
        console.error(`Could not release device lock ${lockId}: ${error.message}`);
      }
    }
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  await captureAll(options);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
