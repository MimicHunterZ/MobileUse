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
            dynamic|static) app="$src/build/$linkage/ios_snapshot_demo_cocoapods" ;;
            *) echo "Invalid MUSE_IOS_COCOAPODS_LINKAGE: $linkage" >&2; exit 1 ;;
        esac
        ;;
    spm)
        app="$src/build/ios_snapshot_demo"
        ;;
    *)
        echo "Invalid MUSE_IOS_FLUTTER_PM: $pm" >&2
        exit 1
        ;;
esac

flutter create --overwrite --platforms ios --empty --no-pub --org dev.mobileuse "$app"
cd "$app"
cp "$src/main.dart" lib/
cp "$src/SceneDelegate.swift" ios/Runner/SceneDelegate.swift
echo '#import "MobileUseFlutterObjC.h"' >> ios/Runner/Runner-Bridging-Header.h
cp "$sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/include/MobileUseFlutterObjC.h" ios/Runner/

if [ "$pm" = "cocoapods" ]; then
    python3 - <<'PY'
from pathlib import Path
import re
p = Path("pubspec.yaml")
text, n = re.subn(
    r"(?m)^flutter:\n",
    "flutter:\n  config:\n    enable-swift-package-manager: false\n",
    p.read_text(),
    count=1,
)
assert n == 1
p.write_text(text)
PY
fi

flutter pub add --offline --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter" ||
    flutter pub add --dev mobileuse_flutter --path="$sdk/flutter/mobileuse_flutter"
printf '\nTRACK_WIDGET_CREATION=true\n' >> ios/Flutter/Debug.xcconfig

if [ "$pm" = "cocoapods" ] && [ "$linkage" = "static" ]; then
    if [ ! -f ios/Podfile ]; then
        flutter build ios --config-only --simulator --debug
    fi
    python3 - <<'PY'
from pathlib import Path
p = Path("ios/Podfile")
text = p.read_text()
if "use_frameworks! :linkage => :static" not in text:
    assert "use_frameworks!" in text, text
    p.write_text(text.replace("use_frameworks!", "use_frameworks! :linkage => :static", 1))
PY
fi

flutter build ios --simulator --debug
