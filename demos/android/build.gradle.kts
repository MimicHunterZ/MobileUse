plugins {
    id("com.android.application")
    kotlin("android")
    kotlin("plugin.compose")
}

val scenarioDir = layout.buildDirectory.dir("generated/scenarioAssets")
val scenarioAssets by tasks.registering(Sync::class) {
    from("scenarios.json")
    into(scenarioDir)
}

android {
    sourceSets.getByName("debug").assets.srcDir(scenarioDir)
    buildFeatures { compose = true }
    packaging.resources.merges += "META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"
    namespace = "io.github.mimichunterz.mobileuse.demo"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.mimichunterz.mobileuse.demo"
        minSdk = 24
        targetSdk = 35
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        create("logs") {
            applicationIdSuffix = ".logs"
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
        }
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

tasks.named("preBuild") { dependsOn(scenarioAssets) }

dependencies {
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    add("logsCompileOnly", "androidx.compose.runtime:runtime:1.7.8")
    releaseCompileOnly("androidx.compose.runtime:runtime:1.7.8")
    debugImplementation(project(":mobileuse-sdk"))
    debugImplementation(project(":mobileuse-compose"))
    debugImplementation("androidx.compose.ui:ui-tooling-data:1.7.8")
    debugImplementation("androidx.activity:activity:1.9.3")
    debugImplementation("androidx.fragment:fragment:1.8.9")
    debugImplementation("androidx.compose.material:material:1.7.8")
}
