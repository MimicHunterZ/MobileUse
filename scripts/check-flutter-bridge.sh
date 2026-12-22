#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
flutter_root=${FLUTTER_ROOT:-$(dirname "$(dirname "$(readlink -f "$(command -v flutter)")")")}
case "${1:-}" in
  android)
    engine=$(tr -d '[:space:]' < "$flutter_root/bin/internal/engine.version")
    test -n "$engine"
    cd sdk/android
    ./gradlew -PflutterEngineVersion="$engine" :mobileuse-flutter:testDebugUnitTest :mobileuse-flutter:assembleDebug
    FLUTTER_ENGINE_VERSION="$engine" python3 ../../scripts/protocol-compile-probes/check.py kotlin
    ;;
  ios)
    sources=sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources
    framework="$flutter_root/bin/cache/artifacts/engine/ios/Flutter.xcframework/ios-arm64_x86_64-simulator"
    swiftc -typecheck -swift-version 6 \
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
    echo "Usage: $0 android|ios" >&2
    exit 2
    ;;
esac
