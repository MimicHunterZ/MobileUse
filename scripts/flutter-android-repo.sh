#!/usr/bin/env bash
# Only for the generated Flutter hosts. A supplied repository is consumed as-is.
set -euo pipefail
android=$(cd "$1/android" && pwd)
root=$(cd "$(dirname "$0")/.." && pwd)
repo=${2-${MOBILEUSE_ANDROID_REPO-}}
if [[ -z $repo ]]; then
    repo="$android/.gradle/mobileuse"
    # This directory belongs to this generated host. Never reuse a removed module.
    rm -rf "$repo"
    "$root/sdk/android/gradlew" -p "$root/sdk/android" -PcentralStaging="$repo" stageSdk
fi

repo=$(cd "$repo" && pwd -P)
cd "$android"
echo "$repo" > mobileuse-repo.txt
cp "$root/VERSION" mobileuse-version.txt
cat >> build.gradle.kts <<'KOTLIN'

val mobileUseRepo = file("mobileuse-repo.txt").readText().trim()
val mobileUseVersion = file("mobileuse-version.txt").readText().trim()
allprojects {
    repositories.exclusiveContent {
        forRepository { repositories.maven(uri(mobileUseRepo)) }
        filter { includeGroup("io.github.mimichunterz") }
    }
}

// Check the actual files chosen by the App, including transitive dependencies.
project(":app") {
    tasks.matching { it.name == "assembleDebug" }.configureEach {
        doLast {
            val found = configurations.getByName("debugRuntimeClasspath").incoming.artifactView {
                componentFilter { it is ModuleComponentIdentifier && it.group == "io.github.mimichunterz" }
            }.artifacts.artifacts.associateBy { it.id.componentIdentifier as ModuleComponentIdentifier }
            val expected = listOf("core", "flutter", "protocol", "sdk", "transport").map { "mobileuse-$it" }
            check(found.keys.map { it.module }.sorted() == expected) { "Unexpected MobileUse artifacts: $found" }
            for ((id, artifact) in found) {
                check(id.version == mobileUseVersion) { "Expected MobileUse $mobileUseVersion, resolved $id" }
                val source = File(mobileUseRepo, "io/github/mimichunterz/${id.module}/${id.version}/${artifact.file.name}")
                val bytes = artifact.file.readBytes()
                check(bytes.contentEquals(source.readBytes())) { "Different bytes for $id" }
                val digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes)
                println("Verified $id SHA-256 ${digest.joinToString("") { "%02x".format(it) }}")
            }
        }
    }
}
KOTLIN
