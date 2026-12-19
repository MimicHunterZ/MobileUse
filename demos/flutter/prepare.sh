#!/bin/bash
set -eu
platform="$1"
app="$2"
src="$(cd "$(dirname "$0")" && pwd)"
flutter create --overwrite --platforms "$platform" --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
cp "$src/main.dart" lib/
cp "$src/scenarios.json" .
sed -i.bak '/^flutter:$/a\
  assets:\
    - scenarios.json
' pubspec.yaml
rm pubspec.yaml.bak
