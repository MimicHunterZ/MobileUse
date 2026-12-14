#!/bin/bash
set -eu
cd "$(dirname "$0")"
src="$PWD"
sdk="$(cd ../../sdk && pwd)"
app="$src/build/ios_snapshot_demo"
flutter create --overwrite --platforms ios --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
cp "$src/main.dart" lib/
cp "$src/SceneDelegate.swift" ios/Runner/SceneDelegate.swift
flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
printf '\nTRACK_WIDGET_CREATION=true\n' >> ios/Flutter/Debug.xcconfig
flutter build ios --simulator --debug
