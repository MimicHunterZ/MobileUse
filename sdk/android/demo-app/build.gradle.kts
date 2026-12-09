plugins {
    id("com.android.application")
    kotlin("android")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.demo"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.mimichunterz.mobileuse.demo"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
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
    debugImplementation(project(":mobileuse-sdk"))
}
