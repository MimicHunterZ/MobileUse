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
  android-host)
    # Exercise the Kotlin version inherited by a plugin in an existing Flutter 3.35 app.
    plugin="$PWD/sdk/flutter/mobileuse_flutter"
    temp=$(mktemp -d)
    trap 'rm -rf "$temp"' EXIT
    flutter create --no-pub --platforms android --empty "$temp/test_host"
    cd "$temp/test_host"
    flutter pub add --dev mobileuse_flutter --path="$plugin"
    sed -i.bak 's/id("org.jetbrains.kotlin.android") version "[^"]*"/id("org.jetbrains.kotlin.android") version "1.8.10"/' android/settings.gradle.kts
    cat >> android/build.gradle.kts <<'KOTLIN'

gradle.projectsEvaluated {
    for (name in listOf(":app", ":mobileuse_flutter")) {
        val version = project(name).plugins.getPlugin(org.jetbrains.kotlin.gradle.plugin.KotlinAndroidPluginWrapper::class.java).pluginVersion
        check(version == "1.8.10") { "$name resolved Kotlin $version" }
    }
}
KOTLIN
    flutter build apk --debug --target-platform android-arm64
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
    echo "Usage: $0 android|android-host|ios" >&2
    exit 2
    ;;
esac
