#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
case "${1:-}" in
  android)
    sdk/android/gradlew -p sdk/android :mobileuse-flutter:testDebugUnitTest :mobileuse-flutter:assembleDebug
    exec python3 scripts/protocol-compile-probes/check.py kotlin
    ;;
  android-host) hosts=(minimum) ;;
  android-host-current) hosts=(current stress) ;;
  android-host-builtin) hosts=(builtin) ;;
  ios)
    flutter_root=${FLUTTER_ROOT:-$(dirname "$(dirname "$(readlink -f "$(command -v flutter)")")")}
    sources=sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources
    framework="$flutter_root/bin/cache/artifacts/engine/ios/Flutter.xcframework/ios-arm64_x86_64-simulator"
    exec swiftc -typecheck -swift-version 6 \
      -D DEBUG -D MOBILEUSE_SINGLE_MODULE \
      -package-name MobileUse -module-name mobileuse_flutter \
      -import-objc-header sdk/ios/Sources/MobileUseRuntime/include/MobileUseRuntime.h \
      -Xcc -include -Xcc "$sources/MobileUseFlutterObjC/include/MobileUseFlutterObjC.h" \
      -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
      -target "$(uname -m)-apple-ios15.0-simulator" -F "$framework" \
      sdk/ios/Sources/{MobileUseProtocol,MobileUseCore,MobileUseTransport,MobileUseUIKit,MobileUse}/*.swift \
      "$sources"/mobileuse_flutter/*.swift
    ;;
  *)
    echo "Usage: $0 android|android-host|android-host-current|android-host-builtin|ios" >&2
    exit 2
    ;;
esac

root=$PWD
plugin="$root/sdk/flutter/mobileuse_flutter"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
for host in "${hosts[@]}"; do
  flutter create --no-pub --platforms android --empty "$temp/$host/test_host"
  cd "$temp/$host/test_host"
  bash "$root/scripts/flutter-android-host.sh" "$host"
  flutter pub get --offline || flutter pub get
  stdlibs=(default)
  if [[ $host != minimum ]]; then stdlibs+=(2.0.0); fi
  for cohort in baseline integrated; do
    if [[ $cohort == integrated ]]; then
      bash "$root/scripts/flutter-android-repo.sh" "$PWD"
      flutter pub add --offline --dev mobileuse_flutter --path="$plugin" ||
        flutter pub add --dev mobileuse_flutter --path="$plugin"
    fi
    for stdlib in "${stdlibs[@]}"; do
      ORG_GRADLE_PROJECT_hostStdlib="$stdlib" flutter build apk --no-pub --debug --target-platform android-arm64
      if [[ $cohort == baseline ]]; then
        mv android/versions.txt "../$stdlib.txt"
      else
        diff -u "../$stdlib.txt" android/versions.txt
        cat android/versions.txt
        apk=build/app/outputs/flutter-apk/app-debug.apk
        unzip -p "$apk" 'classes*.dex' | LC_ALL=C grep -aF 'Lio/github/mimichunterz/mobileuse/core/MainThread;' >/dev/null
        java -cp "$(cat android/d8.path)" "$root/scripts/CheckKotlinRuntime.java" "$(cat android/platform.path)" "$apk"
      fi
    done
  done
done
