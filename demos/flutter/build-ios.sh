#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
pm="${MOBILEUSE_IOS_FLUTTER_PM:-spm}"
linkage="${MOBILEUSE_IOS_COCOAPODS_LINKAGE:-dynamic}"

# Xcode caches precompiled Flutter headers by project path.
revision=$(flutter --version --machine | plutil -extract frameworkRevision raw -o - -)
[[ $revision =~ ^[0-9a-f]{10,40}$ ]] || { echo "Missing Flutter revision" >&2; exit 1; }
build="$src/build/${revision:0:12}"
case "$pm" in
    spm) app="$build/ios_snapshot_demo" ;;
    cocoapods)
        [[ $linkage == static || $linkage == dynamic ]] || { echo "Invalid MOBILEUSE_IOS_COCOAPODS_LINKAGE: $linkage" >&2; exit 1; }
        app="$build/$linkage/ios_snapshot_demo_cocoapods" ;;
    *) echo "Invalid MOBILEUSE_IOS_FLUTTER_PM: $pm" >&2; exit 1 ;;
esac

bash "$src/prepare.sh" ios "$app"
cd "$app"
# Flutter templates differ in the lifecycle entry registered in the Xcode project.
if plutil -extract UIApplicationSceneManifest xml1 -o - ios/Runner/Info.plist >/dev/null 2>&1; then
    entry=SceneDelegate.swift
else
    entry=AppDelegate.swift
    plutil -remove UIMainStoryboardFile ios/Runner/Info.plist
fi
cat "$src/DemoHost.swift" "$src/$entry" > "ios/Runner/$entry"
sed -i '' -E 's/IPHONEOS_DEPLOYMENT_TARGET = 1[0-4]\.[0-9]+;/IPHONEOS_DEPLOYMENT_TARGET = 15.0;/g' ios/Runner.xcodeproj/project.pbxproj
echo '#import "MobileUseFlutterObjC.h"' >> ios/Runner/Runner-Bridging-Header.h
cp "$sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/include/MobileUseFlutterObjC.h" ios/Runner/

node --input-type=module - "$pm" <<'JS_CONFIG'
import {readFileSync,writeFileSync} from 'node:fs'
const path = "pubspec.yaml"
const text = readFileSync(path,"utf8")
if (!/^flutter:$/m.test(text)) throw new Error("Missing flutter section")
writeFileSync(path, text.replace(/^flutter:$/m, "flutter:\n  config:\n    enable-swift-package-manager: " + (process.argv[2] === "spm")))
JS_CONFIG

flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
# The platform view probes are compiled in Runner, outside the Swift package.
cat >> ios/Flutter/Debug.xcconfig <<'XCCONFIG'

TRACK_WIDGET_CREATION=true
SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG
XCCONFIG

if [ "$pm" = "cocoapods" ] && [ "$linkage" = "static" ]; then
    if [ ! -f ios/Podfile ]; then
        flutter build ios --config-only --simulator --debug
    fi
    node --input-type=module <<'JS_CONFIG'
import {readFileSync,writeFileSync} from 'node:fs'
const path = "ios/Podfile"
const text = readFileSync(path,"utf8")
if (!text.includes("use_frameworks!")) throw new Error("Missing use_frameworks!")
const directive = "use_frameworks! :linkage => :static"
if (!text.includes(directive)) writeFileSync(path,text.replace("use_frameworks!",directive))
JS_CONFIG
fi

flutter build ios --simulator --debug
