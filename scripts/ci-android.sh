#!/usr/bin/env bash
set -euo pipefail

# Only the ephemeral GitHub runner should grant KVM access and create this AVD.
if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo "Requires a GitHub-hosted runner" >&2
  exit 1
fi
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
report_android_transport() {
  timeout 5 adb devices -l || true
  timeout 5 adb -s "$ANDROID_SERIAL" shell 'cat /proc/uptime; pidof adbd' || true
}
cleanup() {
  local status=$?
  report_android_transport
  if [[ $status -ne 0 ]]; then
    tail -30 "$log"
    timeout 5 adb -s "$ANDROID_SERIAL" logcat -b all -d -v epoch -s adbd:W || true
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys power | grep -E 'mWakefulness=|mStayOn=' || true
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp=|mShowingLockscreen=' || true
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys input | grep -A 3 'FocusedWindows:' || true
    timeout 5 adb -s "$ANDROID_SERIAL" logcat -d -v brief -s DemoTap:I InputDispatcher:W | tail -30 || true
  fi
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
report_android_transport
# Google Messages' ANR dialog can take focus from the demo on this image.
# Isolate only that preinstalled app and keep Android error dialogs visible.
messaging=com.google.android.apps.messaging
packages=$(adb -s "$ANDROID_SERIAL" shell pm list packages --user 0 "$messaging" | tr -d '\r')
if grep -Fxq "package:$messaging" <<< "$packages"; then
  adb -s "$ANDROID_SERIAL" shell pm disable-user --user 0 "$messaging"
  adb -s "$ANDROID_SERIAL" shell pm list packages -d --user 0 "$messaging" | tr -d '\r' | grep -Fx "package:$messaging"
fi
# Instrumentation can spend several minutes on initial states without input.
# Keep this disposable display interactive for the subsequent real CLI taps.
adb -s "$ANDROID_SERIAL" shell svc power stayon true
adb -s "$ANDROID_SERIAL" shell input keyevent KEYCODE_WAKEUP
adb -s "$ANDROID_SERIAL" shell wm dismiss-keyguard
adb -s "$ANDROID_SERIAL" shell settings put global heads_up_notifications_enabled 0
adb -s "$ANDROID_SERIAL" shell settings put global window_animation_scale 0
adb -s "$ANDROID_SERIAL" shell settings put global transition_animation_scale 0
"$@"
