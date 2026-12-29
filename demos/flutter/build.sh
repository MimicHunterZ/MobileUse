#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
app="$src/../../e2e/flutter/build/snapshot_demo"
bash "$src/prepare.sh" android "$app"
bash "$src/../../scripts/flutter-android-repo.sh" "$app"
cd "$app"
if [[ -n ${MOBILEUSE_FLUTTER_ANDROID_HOST:-} ]]; then
    bash "$src/../../scripts/flutter-android-host.sh" "$MOBILEUSE_FLUTTER_ANDROID_HOST"
    echo 'hostStdlib=2.0.0' >> android/gradle.properties
fi
# The old non-plugin demo used the same path dependency and package_config.json.
if [[ -d .dart_tool/flutter_build && ! -f .dart_tool/flutter_build/dart_plugin_registrant.dart ]]; then
    find .dart_tool/flutter_build -type f \( -name gen_dart_plugin_registrant.stamp -o -name kernel_snapshot_program.stamp \) -delete
    rm -f build/app/intermediates/flutter/debug/flutter_assets/kernel_blob.bin
fi
cp "$src/MainActivity.kt" android/app/src/main/kotlin/dev/mobileuse/snapshot_demo/
flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
sed -i.bak 's/minSdk = flutter.minSdkVersion/minSdk = 24/' android/app/build.gradle.kts
rm android/app/build.gradle.kts.bak
sed -i.bak 's/android:launchMode="singleTop"/android:launchMode="standard"/' android/app/src/main/AndroidManifest.xml
rm android/app/src/main/AndroidManifest.xml.bak
flutter build apk --debug --target-platform android-arm64
