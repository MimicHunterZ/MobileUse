#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
flutter_root="$(dirname "$(dirname "$(realpath "$(command -v flutter)")")")"
engine="$(cat "$flutter_root/bin/cache/engine.stamp")"
(cd "$sdk/android" && ./gradlew -PflutterEngineVersion="$engine" :mobileuse-flutter:assembleDebug :mobileuse-sdk:assembleDebug :mobileuse-core:assembleDebug :mobileuse-protocol:jar)
app="$src/build/snapshot_demo"
flutter create --overwrite --platforms android --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
cp "$src/main.dart" lib/
cp "$src/MainActivity.kt" android/app/src/main/kotlin/dev/mobileuse/snapshot_demo/
flutter pub add --offline mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
sed -i.bak 's/minSdk = flutter.minSdkVersion/minSdk = 26/' android/app/build.gradle.kts
rm android/app/build.gradle.kts.bak
cat >>android/app/build.gradle.kts <<GRADLE
dependencies {
    debugImplementation(files("$sdk/android/mobileuse-protocol/build/libs/mobileuse-protocol-0.1.0.jar"))
    for (module in listOf("core", "sdk", "flutter")) {
        debugImplementation(files("$sdk/android/mobileuse-\$module/build/outputs/aar/mobileuse-\$module-debug.aar"))
    }
    debugImplementation("androidx.startup:startup-runtime:1.2.0")
    debugImplementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
}
GRADLE
flutter build apk --debug --no-pub --target-platform android-arm64
