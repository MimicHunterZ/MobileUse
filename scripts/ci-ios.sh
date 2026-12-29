#!/usr/bin/env bash
set -euo pipefail

# Use only the selected iPhone on the disposable runner.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo "Requires a GitHub-hosted runner" >&2
  exit 1
fi
: "${IOS_RUNTIME:?}" "${IOS_MODEL:?}"
# Overlap the workspace build with Xcode and device discovery. Booting iOS
# while compiling native helpers was much slower on the hosted Macs.
prepare_workspace() {
  # Daemon startup waits for the first adb device list, even on an iOS-only runner.
  if command -v adb >/dev/null; then adb start-server; fi
  pnpm install --frozen-lockfile
  node e2e/shared/build.ts
  if [[ -n "$CI_PREBUILD" ]]; then
    # Populate Node's compile cache before simulator startup. Tests use their own daemon.
    node --input-type=module <<'NODE'
import { createMobileUse } from "./e2e/shared/cli.ts";
const cli = createMobileUse();
try {
  cli("locks");
} finally {
  cli.close();
}
NODE
  fi
}
prepare_workspace &
prepare_pid=$!
udid=""
cleanup() {
  if [[ $? -ne 0 && -s "$RUNNER_TEMP/lldb-process.log" ]]; then
    grep -E 'timed out|execution interrupted|SIGSTOP' "$RUNNER_TEMP/lldb-process.log" || true
  fi
  if [[ -n "$prepare_pid" ]]; then wait "$prepare_pid" || true; fi
  if [[ -n "$udid" ]]; then xcrun simctl shutdown "$udid" || true; fi
}
trap cleanup EXIT
xcodebuild -version
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/Info.plist
selected=$(xcrun simctl list devices available --json |
  jq -er --arg runtime "com.apple.CoreSimulator.SimRuntime.iOS-$IOS_RUNTIME" --arg name "$IOS_MODEL" \
    '[.devices[$runtime][] | select(.name == $name)] | if length == 1 then .[0].udid else error("Expected one simulator") end')
selected_at=$SECONDS
if [[ -n "$CI_PREBUILD" ]]; then
  mkdir -p artifacts
  builds=$(mktemp -d "$PWD/artifacts/ios-builds.XXXXXX")
  export MOBILEUSE_E2E_IOS_BUILDS="$builds"
  MOBILEUSE_E2E_DEVICE="$selected" node --input-type=module <<'NODE'
import { build } from "./e2e/ios/host.ts";
for (const host of process.env.CI_PREBUILD.split(" ")) build(host);
NODE
fi
wait "$prepare_pid"
prepare_pid=""

# The pinned Xcode wrapper calls xcodebuild -runFirstLaunch on every version mismatch.
# The successful device listing above already ran it. Keep the exact simctl it execs.
simctl_bin=/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/bin/simctl
if [[ -x "$simctl_bin" ]] && grep -Fqx 'exec "'"$simctl_bin"'" "${@}"' "$(xcrun --find simctl)"; then
  tools=$(mktemp -d)
  cat > "$tools/xcrun" <<'SH'
#!/bin/bash
if [[ "$1" != simctl ]]; then exec /usr/bin/xcrun "$@"; fi
shift
exec "$CI_SIMCTL" "$@"
SH
  chmod +x "$tools/xcrun"
  export CI_SIMCTL="$simctl_bin" PATH="$tools:$PATH"
  echo "[ci] using initialized $simctl_bin"
else
  echo "[ci] using Xcode's simctl launcher"
fi

# Use the daemon's own lookup once, before simulator startup can stall xcrun.
if [[ "$CI_LLDB" == true ]]; then
  debugger=$(node --input-type=module <<'NODE'
import { execFileSync } from "node:child_process";
import { resolveLldbDap } from "./packages/mobileuse-daemon/src/eval/lldb-dap.ts";
const path = await resolveLldbDap(undefined, new AbortController().signal);
execFileSync(path, ["--help"], { timeout: 180_000 });
console.log(path);
NODE
  )
  test -x "$debugger"
  export MOBILEUSE_LLDB_DAP="$debugger"
  # Each eval detaches and exits. Only the symbol index survives across processes on this runner.
  printf '\nsettings set symbols.enable-lldb-index-cache true\n' >> "$HOME/.lldbinit-lldb-dap"
  printf 'log enable -T -p -a -f "%s" lldb process\n' "$RUNNER_TEMP/lldb-process.log" >> "$HOME/.lldbinit-lldb-dap"
  echo "[ci] LLDB ready before boot after ${SECONDS}s"
fi

compile_eval_snippet() {
  local language=$1 output=$2 owner started
  owner=$(jq -r ".${language}Snippet" <<< "$CI_GATE")
  if [[ "$owner" != "$CI_JOB" ]]; then return; fi
  started=$SECONDS
  node packages/mobileuse-daemon/src/eval/check-snippets.ts "$language"
  export "$output=success"
  echo "[ci] compiled $language before boot in $((SECONDS - started))s"
}
compile_eval_snippet swift CI_SWIFT_SNIPPET
compile_eval_snippet dart CI_DART_SNIPPET
udid=$selected
export MOBILEUSE_E2E_DEVICE="$udid"
sample_cpu() {
  echo "[sample] $1 ${SECONDS}s"
  sysctl -n hw.ncpu hw.memsize vm.swapusage
  ps -A -o %cpu=,rss=,comm= | LC_ALL=C sort -rn | sed -n '1,8p' | awk '{n=split($3,f,"/"); print "[load]",$1,$2,f[n]}'
}
sample_cpu before
export CI138_EARLY="$RUNNER_TEMP/early-selection.json"
MOBILEUSE_E2E_IOS_RUNTIME="$IOS_RUNTIME" MOBILEUSE_E2E_RUN_DIR="$RUNNER_TEMP" MOBILEUSE_E2E_PLATFORM=ios node --input-type=module <<'NODE'
import { checkSelection, collect, exactPattern } from "./e2e/shared/selection.ts";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const { CI_JOB, CI_GATE } = process.env;
const {batches} = JSON.parse(CI_GATE).jobs.find(j=>j.id===CI_JOB);
assert.equal(batches.length,1);
const [b]=batches;
const files=b.suites.map(s=>"e2e/"+b.app+"/"+s+".e2e.ts");
const filters=[...files,...(b.only?["-t",exactPattern(b.only)]:[])];
const t=performance.now();
const tests=collect(process.cwd(),process.env,filters);
checkSelection(tests,files,b.only);
console.log("[sample] early collection ms", Math.round(performance.now()-t), tests.length);
writeFileSync(process.env.CI138_EARLY,JSON.stringify(tests.map(({file,name})=>({file,name}))));
NODE
echo "[ci] simulator selected after ${selected_at}s, starting boot after ${SECONDS}s"
for attempt in 1 2 3; do
  if node scripts/ci-boot.ts "$udid" "$attempt"; then
    echo "[ci] simulator and CLI ready after ${SECONDS}s"
    sample_cpu ready
    node scripts/ci-device.ts &
    run=$!
    while kill -0 "$run" 2>/dev/null; do
      for i in {1..20}; do sleep 1; kill -0 "$run" 2>/dev/null || break; done
      sample_cpu running
    done
    wait "$run"
    node --input-type=module <<'NODE'
import { readFileSync, globSync } from "node:fs";
import assert from "node:assert/strict";
import { testKeys } from "./e2e/shared/selection.ts";
const files=globSync("artifacts/*/expected.json");
assert.equal(files.length,1);
const keys=name=>testKeys(JSON.parse(readFileSync(name,"utf8")));
assert.deepEqual(keys(files[0]),keys(process.env.CI138_EARLY));
console.log("[sample] matched",keys(files[0]));
NODE
    exit 0
  fi
  if ((attempt == 3)); then exit 1; fi
  echo "Simulator $udid boot attempt $attempt failed or timed out" >&2
  xcrun simctl shutdown "$udid" || true
  xcrun simctl erase "$udid" || true
  killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
  sleep 5
done
