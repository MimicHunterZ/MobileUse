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
  android-host|android-host-current|android-host-builtin)
    mode=$1
    plugin="$PWD/sdk/flutter/mobileuse_flutter"
    check_runtime="$PWD/scripts/CheckKotlinRuntime.java"
    temp=$(mktemp -d)
    trap 'rm -rf "$temp"' EXIT
    flutter create --no-pub --platforms android --empty "$temp/test_host"
    cd "$temp/test_host"
    set_host_kgp() {
      sed -i.bak 's/id("org.jetbrains.kotlin.android") version "[^"]*"/id("org.jetbrains.kotlin.android") version "'"$1"'"/' android/settings.gradle.kts
      cat >> android/build.gradle.kts <<KOTLIN

gradle.projectsEvaluated {
    for (host in listOfNotNull(findProject(":app"), findProject(":mobileuse_flutter"))) {
        val version = host.plugins.getPlugin(org.jetbrains.kotlin.gradle.plugin.KotlinAndroidPluginWrapper::class.java).pluginVersion
        check(version == "$1") { host.name + " resolved Kotlin " + version }
    }
}
KOTLIN
    }
    if [[ $mode == android-host ]]; then
      set_host_kgp 2.0.0
    elif [[ $mode == android-host-builtin ]]; then
      sed -i.bak 's/android.builtInKotlin=false/android.builtInKotlin=true/' android/gradle.properties
      sed -i.bak '/id("org.jetbrains.kotlin.android")/d' android/settings.gradle.kts
      cat >> android/build.gradle.kts <<'KOTLIN'

gradle.projectsEvaluated {
    check(providers.gradleProperty("android.builtInKotlin").get() == "true")
    for (host in listOfNotNull(findProject(":app"), findProject(":mobileuse_flutter"))) {
        check(!host.plugins.hasPlugin("org.jetbrains.kotlin.android")) { "${host.name} applied external KGP" }
    }
}
KOTLIN
    fi
    # A newer compiler can be paired with a lower, explicitly declared stdlib.
    cat >> android/app/build.gradle.kts <<'KOTLIN'

val hostStdlib = providers.gradleProperty("hostStdlib").getOrElse("default")
val hostSdk = androidComponents.sdkComponents.sdkDirectory
val hostTools = android.buildToolsVersion
val hostPlatform = android.compileSdk
if (hostStdlib != "default") {
    dependencies { implementation("org.jetbrains.kotlin:kotlin-stdlib:$hostStdlib") }
}

tasks.matching { it.name == "assembleDebug" }.configureEach {
    doLast {
        val withSdk = rootProject.file("with-sdk").exists()
        val graphs = listOf("debugCompileClasspath", "debugRuntimeClasspath", "releaseCompileClasspath", "releaseRuntimeClasspath")
        val versions = graphs.map { name ->
            val graph = configurations.getByName(name).incoming.resolutionResult
            val missing = graph.allDependencies.filterIsInstance<org.gradle.api.artifacts.result.UnresolvedDependencyResult>()
            check(missing.isEmpty()) { "$name unresolved: $missing" }
            val includesPlugin = graph.allComponents.any {
                (it.id as? org.gradle.api.artifacts.component.ProjectComponentIdentifier)?.projectPath == ":mobileuse_flutter"
            }
            check(includesPlugin == (withSdk && name.startsWith("debug"))) { "$name MobileUse: $includesPlugin" }
            val version = graph.allComponents.mapNotNull { it.moduleVersion }
                .single { it.group == "org.jetbrains.kotlin" && it.name == "kotlin-stdlib" }.version
            check(version.substringBefore('.').toInt() >= 2)
            if (!withSdk && hostStdlib != "default") {
                check(version == hostStdlib) { "$name no longer exercises stdlib $hostStdlib (resolved $version)" }
            }
            "$hostStdlib $name kotlin-stdlib $version"
        }
        rootProject.file("stdlib-$hostStdlib.txt").writeText(versions.joinToString("\n", postfix = "\n"))
        val sdk = hostSdk.get().asFile
        rootProject.file("d8.path").writeText("$sdk/build-tools/$hostTools/lib/d8.jar")
        rootProject.file("platform.path").writeText("$sdk/platforms/android-$hostPlatform/android.jar")
    }
}
KOTLIN
    stdlibs=(default)
    if [[ $mode != android-host ]]; then stdlibs+=(2.0.0); fi
    build_host() {
      ORG_GRADLE_PROJECT_hostStdlib="$1" flutter build apk --no-pub --debug --target-platform android-arm64
      if [[ -f android/with-sdk ]]; then
        local apk=build/app/outputs/flutter-apk/app-debug.apk
        unzip -p "$apk" 'classes*.dex' | LC_ALL=C grep -aF 'Lio/github/mimichunterz/mobileuse/core/MainThread;' >/dev/null
        java -cp "$(cat android/d8.path)" "$check_runtime" "$(cat android/platform.path)" "$apk"
      fi
    }
    build_hosts() {
      local stdlib
      mkdir "$temp/$1"
      for stdlib in "${stdlibs[@]}"; do
        build_host "$stdlib"
        mv "android/stdlib-$stdlib.txt" "$temp/$1/"
      done
      if [[ $mode == android-host-current ]]; then
        cp android/{settings,build}.gradle.kts "$temp/"
        set_host_kgp 2.5.0
        build_host 2.0.0
        mv android/stdlib-2.0.0.txt "$temp/$1/kgp-2.5.0.txt"
        mv "$temp/"{settings,build}.gradle.kts android/
      fi
    }
    flutter pub get --offline || flutter pub get
    build_hosts baseline
    flutter pub add --offline --dev mobileuse_flutter --path="$plugin" ||
      flutter pub add --dev mobileuse_flutter --path="$plugin"
    touch android/with-sdk
    build_hosts integrated
    diff -ru "$temp/baseline" "$temp/integrated"
    (cd "$temp/integrated" && grep -H . *.txt)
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
    echo "Usage: $0 android|android-host|android-host-current|android-host-builtin|ios" >&2
    exit 2
    ;;
esac
