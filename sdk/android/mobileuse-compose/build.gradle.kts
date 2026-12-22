plugins {
    id("com.android.library")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.compose"
    compileSdk = 35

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
    compileOnly("androidx.compose.ui:ui:1.7.8")
    compileOnly("androidx.compose.ui:ui-tooling-data:1.7.8")
    testImplementation(kotlin("test"))
    testImplementation("androidx.compose.ui:ui:1.7.8")
}
