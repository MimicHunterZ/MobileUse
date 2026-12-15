plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter"
    compileSdk = 35
    sourceSets.getByName("main").java.srcDir("../../flutter/mobileuse_flutter/android/src/main/kotlin")

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    api(project(":mobileuse-core"))
    val engine = providers.gradleProperty("flutterEngineVersion").get()
    compileOnly("io.flutter:flutter_embedding_debug:1.0.0-$engine") { isTransitive = false }
    testImplementation(kotlin("test"))
}

tasks.withType<Test>().configureEach {
    val fixture = rootProject.file("../../protocol/fixtures/flutter-snapshot.json")
    inputs.file(fixture)
    systemProperty("mobileuse.flutterSnapshotFixture", fixture.absolutePath)
}
