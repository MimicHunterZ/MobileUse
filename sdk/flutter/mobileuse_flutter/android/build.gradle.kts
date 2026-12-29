import org.jetbrains.kotlin.buildtools.api.ExperimentalBuildToolsApi
import org.jetbrains.kotlin.gradle.ExperimentalKotlinGradlePluginApi
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinAndroidProjectExtension
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion
import org.jetbrains.kotlin.gradle.tasks.KotlinJvmCompile

plugins {
    id("com.android.library")
}

if (androidComponents.pluginVersion.major < 9 ||
    providers.gradleProperty("android.builtInKotlin").orNull?.toBoolean() == false
) {
    apply(plugin = "org.jetbrains.kotlin.android")
}

val sdk = file("../../../android")

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter"
    compileSdk = 35
    defaultConfig { minSdk = 24 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets {
        getByName("debug") {
            manifest.srcFile(sdk.resolve("mobileuse-sdk/src/main/AndroidManifest.xml"))
            for (module in listOf("protocol", "core", "transport", "sdk", "flutter")) {
                val src = sdk.resolve("mobileuse-$module/src/main")
                kotlin.srcDir(src.resolve("kotlin"))
                resources.srcDir(src.resolve("resources"))
            }
        }
        getByName("release") {
            kotlin.srcDir("src/noop/kotlin")
        }
        matching { it.name == "profile" }.configureEach {
            kotlin.srcDir("src/noop/kotlin")
        }
    }
}

// Kotlin 2.5 dropped API 2.0. Select a compatible compiler for this plugin only.
// Older KGPs may not define the KOTLIN_2_4 enum constant.
val lastApi20 = KotlinVersion.values().find { it.version == "2.4" }
if (lastApi20 != null && KotlinVersion.DEFAULT > lastApi20) {
    @OptIn(ExperimentalBuildToolsApi::class, ExperimentalKotlinGradlePluginApi::class)
    extensions.configure<KotlinAndroidProjectExtension> {
        compilerVersion.set("2.4.20")
    }
}

tasks.withType<KotlinJvmCompile>().configureEach {
    compilerOptions.jvmTarget.set(JvmTarget.JVM_17)
    compilerOptions.languageVersion.set(KotlinVersion.KOTLIN_2_0)
    compilerOptions.apiVersion.set(KotlinVersion.KOTLIN_2_0)
}

dependencies {
    // Replace the compiler's implicit stdlib with the same floor as the Android SDK.
    api("org.jetbrains.kotlin:kotlin-stdlib:2.0.0")
    debugImplementation("androidx.startup:startup-runtime:1.2.0")
    debugImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    debugImplementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
}
