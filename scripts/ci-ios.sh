#!/usr/bin/env bash
set -euo pipefail

# Use only the selected iPhone on the disposable runner.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo "Requires a GitHub-hosted runner" >&2
  exit 1
fi
: "${IOS_RUNTIME:?}" "${IOS_MODEL:?}"
# Build the CLI and selected apps while Xcode discovers the simulator.
# Compiling during boot competes with CoreSimulator on hosted Macs.
prepare_workspace() {
  pnpm install --frozen-lockfile
  node e2e/shared/build.ts
  # The daemon subscribes to adb before it opens its CLI socket, even on iOS.
  if [[ "$CI_JOB" != *-startup ]]; then adb start-server; fi
}
mkdir -p artifacts
MOBILEUSE_E2E_IOS_SETUP=$(mktemp -d "$PWD/artifacts/ios-setup.XXXXXX")
export MOBILEUSE_E2E_IOS_SETUP
prepare_workspace &
prepare_pid=$!
MOBILEUSE_E2E_RUN_DIR="$MOBILEUSE_E2E_IOS_SETUP" node scripts/ci-device.ts --prepare-ios &
demo_pid=$!
udid=""
cleanup() {
  if [[ -n "$prepare_pid" ]]; then wait "$prepare_pid" || true; fi
  if [[ -n "$demo_pid" ]]; then wait "$demo_pid" || true; fi
  if [[ -n "$udid" ]]; then xcrun simctl shutdown "$udid" || true; fi
}
trap cleanup EXIT
xcodebuild -version
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/Info.plist
# Read the runtime and device type tables used by the first lock request before boot.
selected=$(xcrun simctl list --json |
  jq -er --arg runtime "com.apple.CoreSimulator.SimRuntime.iOS-$IOS_RUNTIME" --arg name "$IOS_MODEL" \
    '[.devices[$runtime][] | select(.isAvailable == true and .name == $name)] | if length == 1 then .[0].udid else error("Expected one simulator") end')
selected_at=$SECONDS
wait "$prepare_pid"
prepare_pid=""
wait "$demo_pid"
demo_pid=""
udid=$selected
export MOBILEUSE_E2E_DEVICE="$udid"
echo "[ci] simulator selected after ${selected_at}s, starting boot after ${SECONDS}s"
for attempt in 1 2 3; do
  if node scripts/ci-boot.ts "$udid" "$attempt"; then
    echo "[ci] simulator and CLI ready after ${SECONDS}s"
    node scripts/ci-device.ts
    exit 0
  fi
  if ((attempt == 3)); then exit 1; fi
  echo "Simulator $udid boot attempt $attempt failed or timed out" >&2
  xcrun simctl shutdown "$udid" || true
  xcrun simctl erase "$udid" || true
  killall -9 com.apple.CoreSimulator.CoreSimulatorService 2>/dev/null || true
  sleep 5
done
