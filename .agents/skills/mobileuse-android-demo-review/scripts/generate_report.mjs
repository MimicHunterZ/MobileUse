#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const usage = `Usage: node .agents/skills/mobileuse-android-demo-review/scripts/generate_report.mjs [options]

Options:
  --device <id>       Android device or emulator (auto-detect one online device)
  --repo <path>       MobileUse repository root (default: current directory)
  --output <file>     Output HTML path (default: e2e/mobileuse-android-demo-review.html)
  --cases <ids>       Comma-separated case IDs (default: all cases)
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
  options.output ??= "e2e/mobileuse-android-demo-review.html";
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
  const found = flatten(capture.json.data.tree).some((node) => node.text === text);
  if (found !== present) {
    throw new Error(
      `${present ? "Expected" : "Unexpected"} visible text: ${text} in ${capture.name}`,
    );
  }
}

function requireCount(capture, count) {
  requireVisibleText(capture, `底层点击次数：${count}`);
}

function requireBlockedPage(capture, blocked) {
  const data = capture.json.data;
  const page = data.pages.find((item) => item.simpleName === "CaseScenarioActivity");
  const root = page && flatten(data.tree).find((node) => node.id === page.rootId);
  if ((root?.visibility?.kind === "blocked") !== blocked) {
    throw new Error(`Activity blocked state mismatch in ${capture.name}`);
  }
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function captureMarkup(capture) {
  const yamlId = capture.yaml.match(/^snapshotId:\s*(\S+)/m)?.[1];
  const jsonId = capture.json.data.snapshotId;
  if (!yamlId || !jsonId) throw new Error(`Missing snapshot ID in ${capture.name}`);
  return `<section class="interaction-state"><div class="case-layout"><section class="case-data"><h3>${escapeHtml(capture.name)} · YAML ${yamlId} / JSON ${jsonId}</h3><p class="expected">${escapeHtml(capture.expected)}</p><details><summary>YAML · ${yamlId}</summary><pre>${escapeHtml(capture.yaml)}</pre></details><details><summary>JSON · ${jsonId}</summary><pre>${escapeHtml(JSON.stringify(capture.json, null, 2))}</pre></details></section><aside class="case-visual"><a class="shot-link" href="#" onclick="event.preventDefault();window.open(this.querySelector('img').src)"><img loading="lazy" alt="${escapeHtml(capture.name)} screenshot" src="data:image/png;base64,${capture.screenshot}"></a></aside></div></section>`;
}

function renderInteractions(captures) {
  const byCase = new Map();
  for (const capture of captures) {
    const id = capture.name.slice(0, 3);
    byCase.set(id, [...(byCase.get(id) ?? []), capture]);
  }
  return [...byCase]
    .map(
      ([, states]) =>
        `<details class="interaction" open><summary>弹窗交互采集 · ${states.length} 个状态</summary><p class="interaction-intro">Android 模拟器逐步点击采集；左侧为状态说明和树输出，右侧为该状态的截图。</p><div class="interaction-states">${states.map(captureMarkup).join("")}</div></details>`,
    )
    .join("");
}

function renderCase(item, capture, interactions = "") {
  const tree = capture.json.data;
  const jsonId = tree.snapshotId;
  const yamlId = capture.yaml.match(/^snapshotId:\s*(\S+)/m)?.[1];
  if (!yamlId) throw new Error(`Missing YAML snapshot ID for ${item.id}`);
  const search = escapeHtml(`${item.id} ${item.title} ${item.group}`.toLowerCase());
  return `<article class="case" data-group="${escapeHtml(item.group)}" data-search="${search}"><div class="case-layout"><section class="case-data"><header><span class="id">${escapeHtml(item.id)}</span><div><h2>${escapeHtml(item.title)}</h2><span class="group">${escapeHtml(item.group)}</span></div></header><p class="expected">${escapeHtml(item.expected)}</p><details><summary>YAML · ${yamlId}</summary><pre>${escapeHtml(capture.yaml)}</pre></details><details><summary>JSON · ${jsonId}</summary><pre>${escapeHtml(JSON.stringify(capture.json, null, 2))}</pre></details></section><aside class="case-visual"><a class="shot-link" href="#" onclick="event.preventDefault();window.open(this.querySelector('img').src)"><img loading="lazy" alt="${escapeHtml(item.id)} ${escapeHtml(item.title)} screenshot" src="data:image/png;base64,${capture.screenshot}"></a></aside></div>${interactions}</article>`;
}

function renderHtml(cases, baseCaptures, interactionCaptures) {
  const css = `:root{color-scheme:light dark;font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;--bg:#f3f5f8;--panel:#fff;--line:#dce2e8;--ink:#1d2733;--muted:#5e6b78;--accent:#087f8c}@media(prefers-color-scheme:dark){:root{--bg:#12161b;--panel:#1b222a;--line:#34404c;--ink:#e7edf3;--muted:#a8b4c0;--accent:#65d4dc}}@media(max-width:760px){.layout{min-width:760px;margin-left:0;margin-right:0}}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink)}.top{position:sticky;top:0;z-index:2;background:var(--panel);border-bottom:1px solid var(--line);padding:18px max(20px,calc((100vw - 1260px)/2)) 14px;box-shadow:0 2px 12px #0001}.top h1{margin:0 0 4px;font-size:22px}.meta{color:var(--muted);font-size:13px}.controls{display:flex;gap:10px;margin-top:12px}.controls input,.controls select{padding:9px 11px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink)}.controls input{flex:1}.layout{max-width:1260px;margin:20px auto;padding:0 18px}.case-layout{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(260px,.85fr);gap:18px;align-items:start}.case-data{min-width:0}.case-visual{min-width:0;position:sticky;top:150px}.case{background:var(--panel);border:1px solid var(--line);border-radius:12px;margin:0 0 18px;padding:16px;scroll-margin-top:150px}.case header{display:flex;align-items:center;gap:12px}.id{font:700 16px ui-monospace,monospace;color:var(--accent);background:color-mix(in srgb,var(--accent) 12%,transparent);padding:7px 9px;border-radius:7px}.case h2{font-size:18px;margin:0}.group{font-size:12px;color:var(--muted)}.expected{color:var(--muted);margin:10px 0 14px}.shot-link{display:block;max-width:none;margin:0;background:#e9edf1;border-radius:8px;overflow:hidden}.shot-link img{display:block;width:100%;height:auto;max-height:calc(100vh - 170px);object-fit:contain}.case details{border-top:1px solid var(--line);padding:9px 0}.case summary{cursor:pointer;font-weight:600}.case pre{white-space:pre-wrap;overflow:auto;max-height:620px;padding:12px;border-radius:8px;background:var(--bg);font:12px/1.5 ui-monospace,SFMono-Regular,monospace}.case>.interaction{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin-top:16px}.case>.interaction>summary{font-size:16px}.interaction-intro{color:var(--muted);margin:8px 0 14px}.interaction-states{display:grid;gap:14px}.interaction-state{border:1px solid var(--line);border-radius:9px;padding:12px}.interaction-state .case-layout{gap:16px}.interaction-state .case-data h3{font-size:15px;margin:0 0 8px}.interaction-state .case-visual{position:static;top:auto}.interaction-state .shot-link{margin:0}.interaction-state .shot-link img{max-height:calc(100vh - 210px)}.empty{display:none;color:var(--muted);padding:30px;text-align:center}`;
  const groups = [...new Set(cases.map((item) => item.group))];
  const articles = cases.map((item) =>
    renderCase(
      item,
      baseCaptures.get(item.id),
      renderInteractions(interactionCaptures.filter((capture) => capture.name.startsWith(item.id))),
    ),
  );
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>MobileUse Android Demo Review</title><style>${css}</style></head><body><div class="top"><h1>MobileUse Android Demo Review</h1><div class="meta">${cases.length} 个场景 · YAML 与 JSON 均由 muse tree 采集 · A30/A31 含弹窗交互采集</div><div class="controls"><input id="search" type="search" placeholder="按编号、场景名或分组筛选"><select id="group"><option value="">全部分组</option>${groups.map((group) => `<option>${escapeHtml(group)}</option>`).join("")}</select></div></div><main class="layout">${articles.join("")}<div id="empty" class="empty">没有匹配的场景</div></main><script>const search=document.querySelector('#search');const group=document.querySelector('#group');const cases=[...document.querySelectorAll('.case')];function filter(){const query=search.value.trim().toLowerCase();let visible=0;for(const item of cases){const show=item.dataset.search.includes(query)&&(!group.value||item.dataset.group===group.value);item.hidden=!show;if(show)visible++;}document.querySelector('#empty').style.display=visible?'none':'block';}search.addEventListener('input',filter);group.addEventListener('change',filter);</script></body></html>`;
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

async function waitForCaseActivity(cli, repo, env) {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const data = runJson(cli, ["tree", "--full"], repo, env).data;
    if (data.pages.some((page) => page.simpleName === "CaseScenarioActivity")) return;
    await sleep(250);
  }
  throw new Error("CaseScenarioActivity did not become visible");
}

function createCapture({ name, expected, device, cli, repo, env }) {
  const yaml = run("node", [cli, "tree", "--full"], repo, env);
  const jsonRaw = run("node", [cli, "tree", "--full", "--format", "json"], repo, env);
  const json = JSON.parse(jsonRaw);
  if (!json.ok) throw new Error(`${json.error.code}: ${json.error.message}`);
  const screenshot = run(
    "adb",
    ["-s", device, "exec-out", "screencap", "-p"],
    repo,
    process.env,
    null,
  ).toString("base64");
  return { name, expected, yaml, json, screenshot };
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
  run("adb", ["-s", device, "install", "-r", apk], repo);
  await sleep(2000);
  const lock = runJson(
    cli,
    ["lock", "--device", device, "--note", "capture Android demo review"],
    repo,
    process.env,
  );
  const lockId = lock.data.lockId;
  const env = { ...process.env, MUSE_LOCK: lockId };
  const baseCaptures = new Map();
  const interactionCaptures = [];
  const captureCase = async (item) => {
    startCase(device, appId, item.id);
    await sleep(700);
    await waitForCaseActivity(cli, repo, env);
    const capture = createCapture({
      name: `${item.id} 初始页面`,
      expected: item.expected,
      device,
      cli,
      repo,
      env,
    });
    baseCaptures.set(item.id, capture);
    console.log(`Captured ${item.id} ${item.title}`);
  };
  const captureState = async (name, expected) => {
    const capture = createCapture({ name, expected, device, cli, repo, env });
    interactionCaptures.push(capture);
    return capture;
  };
  const begin = async (id) => {
    const item = allCases.find((candidate) => candidate.id === id);
    startCase(device, appId, id);
    await waitForCaseActivity(cli, repo, env);
    return item;
  };
  try {
    for (const item of cases) await captureCase(item);
    const a30 = allCases.find((item) => item.id === "A30");
    if (cases.some((item) => item.id === "A30")) {
      await begin("A30");
      let data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "打开原生 Dialog"));
      await sleep(800);
      let capture = await captureState("A30 原生 Dialog 打开", a30.expected);
      requireVisibleText(capture, "原生 Dialog");
      requireCount(capture, 0);
      requireBlockedPage(capture, true);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "点击底层按钮"));
      await sleep(300);
      capture = await captureState(
        "A30 弹窗期间点击底层按钮",
        "弹窗期间点击底层按钮后，点击次数仍为 0，Dialog 保持显示。",
      );
      requireVisibleText(capture, "原生 Dialog");
      requireCount(capture, 0);
      requireBlockedPage(capture, true);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "关闭弹窗"));
      await sleep(450);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "点击底层按钮"));
      await sleep(250);
      capture = await captureState(
        "A30 关闭弹窗后底层按钮恢复",
        "关闭 Dialog 后点击底层按钮，计数更新为 1，Activity 页面树不再标记为 blocked。",
      );
      requireCount(capture, 1);
      requireBlockedPage(capture, false);
    }
    if (cases.some((item) => item.id === "A31")) {
      await begin("A31");
      let data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "打开 Compose Popup"));
      await sleep(400);
      let capture = await captureState(
        "A31 Compose Popup 打开",
        "Popup 菜单项已显示，底层点击次数为 0，Activity 页面树标记为 blocked。",
      );
      requireVisibleText(capture, "Popup 菜单项");
      requireCount(capture, 0);
      requireBlockedPage(capture, true);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "Popup 菜单项"));
      await sleep(300);
      capture = await captureState(
        "A31 选择 Popup 菜单项后",
        "选择 Popup 菜单项后，菜单关闭，底层点击次数仍为 0。",
      );
      requireVisibleText(capture, "Popup 菜单项", false);
      requireCount(capture, 0);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "打开 Compose Dialog"));
      await sleep(800);
      capture = await captureState(
        "A31 Compose Dialog 打开",
        "Compose Dialog 已显示，底层点击次数为 0，Activity 页面树标记为 blocked。",
      );
      requireVisibleText(capture, "Compose Dialog");
      requireCount(capture, 0);
      requireBlockedPage(capture, true);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "点击底层按钮"));
      await sleep(300);
      capture = await captureState(
        "A31 Dialog 期间点击底层按钮",
        "Dialog 期间点击底层按钮后，点击次数仍为 0，Dialog 保持显示。",
      );
      requireVisibleText(capture, "Compose Dialog");
      requireCount(capture, 0);
      requireBlockedPage(capture, true);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "关闭弹窗"));
      await sleep(450);
      data = runJson(cli, ["tree", "--full"], repo, env).data;
      tapNode(device, findNode(data, "点击底层按钮"));
      await sleep(250);
      capture = await captureState(
        "A31 关闭 Dialog 后底层按钮恢复",
        "关闭 Dialog 后点击底层按钮，计数更新为 1，Activity 页面树不再标记为 blocked。",
      );
      requireCount(capture, 1);
      requireBlockedPage(capture, false);
    }
    mkdirSync(dirname(output), { recursive: true });
    const html = renderHtml(cases, baseCaptures, interactionCaptures);
    writeFileSync(output, html);
    console.log(
      `Wrote ${output} (${cases.length} cases, ${interactionCaptures.length} interaction states)`,
    );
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
