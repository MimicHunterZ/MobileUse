plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter"
    compileSdk = 35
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
}

dependencies {
    api(project(":mobileuse-core"))
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    // The host supplies its own engine. Compile the published bridge against Flutter 3.35.0.
    val embedding = "io.flutter:flutter_embedding_debug:1.0.0-1e9a811bf8e70466596bcf0ea3a8b5adb5f17f7f"
    compileOnly(embedding) { isTransitive = false }
    testImplementation(embedding) { isTransitive = false }
    testImplementation(kotlin("test"))
}
