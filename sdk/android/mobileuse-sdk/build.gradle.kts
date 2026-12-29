plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.sdk"
    compileSdk = 35
    // A library's test APK otherwise targets minSdk. Its compatibility
    // dialog can keep focus even after the instrumentation process exits.
    testOptions.targetSdk = 35

    defaultConfig {
        minSdk = 24
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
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
    implementation(project(":mobileuse-transport"))
    implementation("androidx.startup:startup-runtime:1.2.0")
    implementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    testImplementation(kotlin("test"))
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.7.3")
}
