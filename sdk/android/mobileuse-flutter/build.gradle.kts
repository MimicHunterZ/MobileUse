plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter"
    compileSdk = 35
    sourceSets.getByName("main").java.srcDirs(
        "../../flutter/mobileuse_flutter/android/src/main/kotlin",
        "../../flutter/mobileuse_flutter/android/src/debug/kotlin",
    )

    // Compile-only probes exercise the same visibility as a bridge caller.
    providers.gradleProperty("protocolProbeDir").orNull?.let { probe ->
        sourceSets.getByName("test").java.srcDir(probe)
    }

    defaultConfig {
        minSdk = 24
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
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    val engine = providers.gradleProperty("flutterEngineVersion").get()
    compileOnly("io.flutter:flutter_embedding_debug:1.0.0-$engine") { isTransitive = false }
    testImplementation("io.flutter:flutter_embedding_debug:1.0.0-$engine") { isTransitive = false }
    testImplementation(kotlin("test"))
}
