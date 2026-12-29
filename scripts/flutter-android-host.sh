#!/usr/bin/env bash
# Configure a generated Android test host. The Git plugin never changes these settings.
set -euo pipefail
scripts=$(cd "$(dirname "$0")" && pwd)
flutter_root=${FLUTTER_ROOT:-$(dirname "$(dirname "$(readlink -f "$(command -v flutter)")")")}
case "$1" in
  minimum) agp=8.9.1; compiler=2.0.0 ;;
  current) agp=9.1.0; compiler=2.4.0 ;;
  stress) agp=9.1.0; compiler=2.5.0 ;;
  builtin) agp=9.3.1; compiler=2.4.10 ;;
  *) echo "Unknown Flutter Android host: $1" >&2; exit 2 ;;
esac
case "$1" in
  minimum|stress)
    sed -i.bak 's/id("org.jetbrains.kotlin.android") version "[^"]*"/id("org.jetbrains.kotlin.android") version "'"$compiler"'"/' android/settings.gradle.kts
    ;;
  builtin)
    sed -i.bak 's/android.builtInKotlin=false/android.builtInKotlin=true/' android/gradle.properties
    sed -i.bak '/id("org.jetbrains.kotlin.android")/d' android/settings.gradle.kts
    ;;
esac
cat >> android/gradle.properties <<PROPERTIES

hostEngine=$(tr -d '[:space:]' < "$flutter_root/bin/internal/engine.version")
hostAgp=$agp
hostCompiler=$compiler
PROPERTIES
cat "$scripts/flutter-android-host.gradle.kts" >> android/app/build.gradle.kts
