#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
pm="${MUSE_IOS_FLUTTER_PM:-spm}"
linkage="${MUSE_IOS_COCOAPODS_LINKAGE:-dynamic}"

case "$pm" in
    cocoapods)
        case "$linkage" in
            dynamic|static) app="$src/../../e2e/flutter/build/$linkage/ios_snapshot_demo_cocoapods" ;;
            *) echo "Invalid MUSE_IOS_COCOAPODS_LINKAGE: $linkage" >&2; exit 1 ;;
        esac
        ;;
    spm)
        app="$src/../../e2e/flutter/build/ios_snapshot_demo"
        ;;
    *)
        echo "Invalid MUSE_IOS_FLUTTER_PM: $pm" >&2
        exit 1
        ;;
esac

bash "$src/prepare.sh" ios "$app"
cd "$app"
cp "$src/SceneDelegate.swift" ios/Runner/SceneDelegate.swift
echo '#import "MobileUseFlutterObjC.h"' >> ios/Runner/Runner-Bridging-Header.h
cp "$sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/include/MobileUseFlutterObjC.h" ios/Runner/

if [ "$pm" = "cocoapods" ]; then
    node --input-type=module <<'JS_CONFIG'
import {readFileSync,writeFileSync} from 'node:fs'
const path = "pubspec.yaml"
const text = readFileSync(path,"utf8")
if (!/^flutter:$/m.test(text)) throw new Error("Missing flutter section")
writeFileSync(path, text.replace(/^flutter:$/m, "flutter:\n  config:\n    enable-swift-package-manager: false"))
JS_CONFIG
fi

flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
printf '\nTRACK_WIDGET_CREATION=true\n' >> ios/Flutter/Debug.xcconfig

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
