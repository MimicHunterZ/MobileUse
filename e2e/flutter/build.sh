#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
app="$src/build/snapshot_demo"
flutter create --overwrite --platforms android --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
# The old non-plugin demo used the same path dependency and package_config.json.
if [[ -d .dart_tool/flutter_build && ! -f .dart_tool/flutter_build/dart_plugin_registrant.dart ]]; then
    find .dart_tool/flutter_build -type f \( -name gen_dart_plugin_registrant.stamp -o -name kernel_snapshot_program.stamp \) -delete
    rm -f build/app/intermediates/flutter/debug/flutter_assets/kernel_blob.bin
fi
cp "$src/main.dart" lib/
cp "$src/MainActivity.kt" android/app/src/main/kotlin/dev/mobileuse/snapshot_demo/
flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
sed -i.bak 's/minSdk = flutter.minSdkVersion/minSdk = 26/' android/app/build.gradle.kts
rm android/app/build.gradle.kts.bak
flutter build apk --debug --no-pub --target-platform android-arm64
