#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
sdk="$root/sdk/android"
fixture="$root/e2e/android/fixtures/locate"
mkdir -p "$1"
out=$(cd "$1" && pwd)
work="$out/project"
app="$work/locate-fixture"
repo="$work/repo/dev/locate/legacy/1.0"
mkdir -p "$app/libs" "$repo"
cp "$fixture/settings.gradle" "$work"
cp "$sdk/gradle.properties" "$work"
cp -R "$fixture/src" "$fixture/build.gradle.kts" "$app"
cp "$fixture/legacy.pom" "$repo/legacy-1.0.pom"
(cd "$fixture/legacy" && zip -q -r "$repo/legacy-1.0.aar" AndroidManifest.xml res)
"$sdk/gradlew" -p "$sdk" -PmobileuseLocateFixture stageLocateSdk
cp "$sdk/build/locate-sdk/"* "$app/libs/"
if [[ -f "$sdk/local.properties" ]]; then
    grep '^sdk.dir=' "$sdk/local.properties" > "$work/local.properties" || true
fi

gradle="$sdk/gradlew"
agp=8.11.1
if [[ -n "${MUSE_E2E_GRADLE_9:-}" ]]; then
    gradle="$MUSE_E2E_GRADLE_9"
    agp=9.4.0
fi
build() {
    "$gradle" -p "$work" -Pagp="$agp" -PmobileusePlugin="$sdk/xml-locate-plugin" \
        -Pandroid.enableJetifier=true "$@"
}
debug="$app/build/outputs/apk/debug/locate-fixture-debug.apk"
build :locate-fixture:assembleDebug :locate-fixture:writeLocateToolchain
cp "$debug" "$out/baseline.apk"
sdk_path=$(cat "$app/build/e2e/android-sdk.txt")
for version in 35.0.0 36.0.0; do
    aapt="$sdk_path/build-tools/$version/aapt2"
    if [[ -x "$aapt" ]]; then break; fi
done
if [[ ! -x "$aapt" ]]; then
    echo 'Install Android Build Tools 35.0.0 or 36.0.0' >&2
    exit 1
fi
echo "$aapt" > "$out/aapt.txt"
layout="$app/src/main/res/layout"
{
    echo '<!--'
    head -c 5242880 /dev/zero | LC_ALL=C tr '\000' x
    echo '-->'
    echo '<View xmlns:android="http://schemas.android.com/apk/res/android" android:layout_width="1dp" android:layout_height="1dp" />'
} > "$layout/before_rename.xml"
build -PmobileuseLocateTagged :locate-fixture:assembleDebug
"$aapt" dump xmltree --file res/layout/before_rename.xml "$debug" > "$out/before.xmltree"
grep -q 'MUSE_XML_2|project|res/layout/before_rename.xml|' "$out/before.xmltree"
mv "$layout/before_rename.xml" "$layout/after_rename.xml"
build -PmobileuseLocateTagged :locate-fixture:assembleDebug
"$aapt" dump resources "$debug" > "$out/renamed.txt"
"$aapt" dump xmltree --file res/layout/after_rename.xml "$debug" > "$out/after.xmltree"
grep -q 'MUSE_XML_2|project|res/layout/after_rename.xml|' "$out/after.xmltree"
if grep -q 'layout/before_rename' "$out/renamed.txt"; then exit 1; fi
rm "$layout/after_rename.xml"
build -PmobileuseLocateTagged :locate-fixture:assembleDebug :locate-fixture:assembleRelease
cp "$debug" "$out/tagged.apk"
cp "$app/build/outputs/apk/release/locate-fixture-release-unsigned.apk" "$out/release.apk"
"$aapt" dump resources "$debug" > "$out/deleted.txt"
if grep -Eq 'layout/(before|after)_rename' "$out/deleted.txt"; then exit 1; fi
for kind in baseline tagged; do
    "$aapt" dump xmltree --file res/layout/legacy.xml "$out/$kind.apk" > "$out/$kind.xmltree"
    grep -q 'E: androidx.core.widget.NestedScrollView' "$out/$kind.xmltree"
done
grep -q 'MUSE_XML_2|aar|res/layout/legacy.xml|' "$out/tagged.xmltree"
"$aapt" dump resources "$out/release.apk" > "$out/release.txt"
if grep -q 'id/mobileuse_locate_xml_source' "$out/release.txt"; then exit 1; fi
