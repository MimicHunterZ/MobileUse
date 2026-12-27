#!/usr/bin/env bash
set -euo pipefail

# Use only the selected iPhone on the disposable runner.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
: "${IOS_RUNTIME:?}" "${IOS_MODEL:?}"
xcodebuild -version
/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/Info.plist
udid=$(xcrun simctl list devices available --json |
  jq -er --arg runtime "com.apple.CoreSimulator.SimRuntime.iOS-$IOS_RUNTIME" --arg name "$IOS_MODEL" \
    '[.devices[$runtime][] | select(.name == $name)] | if length == 1 then .[0].udid else error("Expected one simulator") end')
export MOBILEUSE_E2E_DEVICE="$udid"
trap 'xcrun simctl shutdown "$udid" || true' EXIT
for attempt in 1 2 3; do
  if node scripts/ci-boot.ts "$udid" "$attempt"; then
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
