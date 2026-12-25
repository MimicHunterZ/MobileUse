#!/bin/bash
set -eu
platform="$1"
app="$2"
src="$(cd "$(dirname "$0")" && pwd)"
flutter create --overwrite --platforms "$platform" --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
cp "$src/"*.dart lib/
cp "$src/scenarios.json" .
sed -i.bak '/^flutter:$/a\
  assets:\
    - scenarios.json
' pubspec.yaml
rm pubspec.yaml.bak

# Opt in only for the generated host. Preserve Dart line numbers for locate assertions.
if [ "${MOBILEUSE_FLUTTER_UI_PACKAGES:-0}" = 1 ]; then
    sed -i.bak -e '/^  material_ui:/d' -e '/^  cupertino_ui:/d' -e '/^dependencies:$/a\
  material_ui: ^1.1.0\
  cupertino_ui: ^1.0.0
' pubspec.yaml
    sed -i.bak -e 's|package:flutter/material.dart|package:material_ui/material_ui.dart|g' \
        -e 's|package:flutter/cupertino.dart|package:cupertino_ui/cupertino_ui.dart|g' lib/*.dart
    rm pubspec.yaml.bak lib/*.dart.bak
fi
