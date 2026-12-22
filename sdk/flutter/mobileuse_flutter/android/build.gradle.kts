plugins {
    id("com.android.library")
}

val sdk = file("../../../android")

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter"
    compileSdk = 35
    defaultConfig { minSdk = 26 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets {
        getByName("debug") {
            manifest.srcFile(sdk.resolve("mobileuse-sdk/src/main/AndroidManifest.xml"))
            for (module in listOf("protocol", "core", "transport", "sdk", "flutter")) {
                val src = sdk.resolve("mobileuse-$module/src/main")
                java.srcDir(src.resolve("kotlin"))
                resources.srcDir(src.resolve("resources"))
            }
        }
        getByName("release") {
            java.srcDir("src/noop/kotlin")
        }
        matching { it.name == "profile" }.configureEach {
            java.srcDir("src/noop/kotlin")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    debugImplementation("androidx.startup:startup-runtime:1.2.0")
    debugImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    debugImplementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
}
