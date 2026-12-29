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
  pnpm install --frozen-lockfile
  node e2e/shared/build.ts
}
prepare_workspace &
prepare_pid=$!
date +%s > "$CI138_TRACE.origin"
/usr/bin/vm_stat 1 > "$CI138_TRACE.vm" &
vm_pid=$!
/usr/sbin/iostat -w 1 > "$CI138_TRACE.io" &
io_pid=$!
udid=""
cleanup() {
  kill "$vm_pid" "$io_pid" || true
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
wait "$prepare_pid"
prepare_pid=""
udid=$selected
export MOBILEUSE_E2E_DEVICE="$udid"
node scripts/ci138-host.ts preboot "$RUNNER_TEMP/ci138-verified-path"
echo "[ci] simulator selected after ${selected_at}s, starting boot after ${SECONDS}s"
for attempt in 1 2 3; do
  if node scripts/ci-boot.ts "$udid" "$attempt"; then
    echo "[ci] simulator and CLI ready after ${SECONDS}s"
    node scripts/ci138-host.ts running "$RUNNER_TEMP/ci138-verified-path" &
    probe=$!
    result=0
    node scripts/ci-device.ts || result=$?
    wait "$probe" || result=$?
    exit "$result"
  fi
  if ((attempt == 3)); then exit 1; fi
  echo "Simulator $udid boot attempt $attempt failed or timed out" >&2
  xcrun simctl shutdown "$udid" || true
  xcrun simctl erase "$udid" || true
  killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
  sleep 5
done
