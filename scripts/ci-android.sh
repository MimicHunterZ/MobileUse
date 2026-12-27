#!/usr/bin/env bash
set -euo pipefail

# Only the ephemeral GitHub runner should grant KVM access and create this AVD.
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
: "${ANDROID_HOME:?}" "${ANDROID_IMAGE:?}" "${RUNNER_TEMP:?}"
test -c /dev/kvm
if [[ ! -r /dev/kvm || ! -w /dev/kvm ]]; then
  sudo chgrp "$(id -g)" /dev/kvm
  sudo chmod g+rw /dev/kvm
fi

export ANDROID_AVD_HOME="$RUNNER_TEMP/mobileuse-avd"
export ANDROID_SERIAL=emulator-5554
export MOBILEUSE_E2E_DEVICE="$ANDROID_SERIAL"
mkdir -p "$ANDROID_AVD_HOME"
echo no | avdmanager create avd --name mobileuse --package "$ANDROID_IMAGE" --device pixel_6
adb start-server
log="$RUNNER_TEMP/emulator.log"
"$ANDROID_HOME/emulator/emulator" -avd mobileuse -port 5554 -no-snapshot -no-window \
  -no-audio -no-boot-anim -gpu swiftshader_indirect -no-metrics > "$log" 2>&1 &
emulator_pid=$!
cleanup() {
  if [[ $? -ne 0 ]]; then tail -60 "$log"; fi
  if kill -0 "$emulator_pid" 2>/dev/null; then
    timeout 10 adb -s "$ANDROID_SERIAL" emu kill || kill "$emulator_pid" || true
  fi
}
trap cleanup EXIT
deadline=$((SECONDS + 240))
until [[ $(timeout 5 adb -s "$ANDROID_SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]]; do
  if ! kill -0 "$emulator_pid" 2>/dev/null || ((SECONDS >= deadline)); then
    echo "Android emulator did not boot" >&2
    exit 1
  fi
  sleep 2
done
echo "Android ready after ${SECONDS}s"
adb -s "$ANDROID_SERIAL" shell input keyevent KEYCODE_WAKEUP
adb -s "$ANDROID_SERIAL" shell wm dismiss-keyguard
sdk/android/gradlew -p sdk/android :demo-app:connectedDebugAndroidTest :mobileuse-sdk:connectedDebugAndroidTest
"$@"
