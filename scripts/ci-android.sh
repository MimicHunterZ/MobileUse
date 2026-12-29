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
adb version
ADB_TRACE=transport adb start-server
adb track-devices -l > "$RUNNER_TEMP/track-devices.log" &
tracker=$!
log="$RUNNER_TEMP/emulator.log"
"$ANDROID_HOME/emulator/emulator" -avd mobileuse -port 5554 -no-snapshot -no-window \
  -no-audio -no-boot-anim -gpu swiftshader_indirect -no-metrics > "$log" 2>&1 &
emulator_pid=$!
cleanup() {
  if [[ $? -ne 0 ]]; then
    tail -30 "$log"
    # Collect only input routing, power state and demo touches on this disposable AVD.
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys power | grep -E 'mWakefulness=|mStayOn=' || true
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys window | grep -E 'mCurrentFocus=|mFocusedApp=|mShowingLockscreen=' || true
    timeout 5 adb -s "$ANDROID_SERIAL" shell dumpsys input | grep -A 3 'FocusedWindows:' || true
    timeout 5 adb -s "$ANDROID_SERIAL" logcat -d -v brief -s DemoTap:I InputDispatcher:W | tail -30 || true
  fi
  kill "$tracker" || true
  cat "$RUNNER_TEMP/track-devices.log"
  echo
  timeout 5 adb devices -l || true
  timeout 5 adb -s "$ANDROID_SERIAL" shell 'cat /proc/uptime; pidof adbd; getprop ro.build.version.sdk; cat /proc/sys/kernel/random/boot_id' || true
  timeout 5 adb -s "$ANDROID_SERIAL" logcat -b all -d -v epoch -s adbd:I init:I lmkd:I ActivityManager:W | grep -Ei 'adbd|lmkd|usb|qemu|killing.*com.android' | tail -80 || true
  grep -iE 'offline|emulator-[0-9]+.*(kicked|kicking|failed|disconnect|closed|register|reset|unexpected|EOF|unref)|transport error|Broken pipe' "/tmp/adb.$UID.log" | tail -80 || true
  grep -Ei 'adbd|usb|warn|error|disconnect|restart' "$log" | tail -45 || true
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
adb devices -l
adb -s "$ANDROID_SERIAL" shell 'cat /proc/uptime; pidof adbd; cat /proc/sys/kernel/random/boot_id'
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
