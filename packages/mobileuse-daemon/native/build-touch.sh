#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Library/Android/sdk"}}
d8=$(printf '%s\n' "$sdk"/build-tools/*/d8 | sort -V | tail -1)
android=$(printf '%s\n' "$sdk"/platforms/android-*/android.jar | sort -V | tail -1)
if [[ ! -x "$d8" || ! -f "$android" ]]; then
  echo 'Building mobileuse-touch.jar requires Android SDK platform and build-tools (ANDROID_HOME)' >&2
  exit 1
fi
mkdir -p build/touch dist
rm -f build/touch/MobileUse*.class
javac --release 17 -Xlint:all -Werror -cp "$android" -d build/touch native/MobileUse{Touch,Gesture}.java
"$d8" --min-api 24 --lib "$android" --output dist/mobileuse-touch.jar build/touch/MobileUse{Touch,Gesture*}.class
