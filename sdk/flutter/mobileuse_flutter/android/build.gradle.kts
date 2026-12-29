plugins {
    id("com.android.library")
}

android {
    namespace = "io.github.mimichunterz.mobileuse.flutter.entry"
    compileSdk = 35
    defaultConfig { minSdk = 24 }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets {
        matching { it.name == "release" || it.name == "profile" }.configureEach {
            java.srcDir("src/noop/java")
        }
    }
}

val mobileUseVersion = file("../../../../VERSION").readText().trim()

dependencies {
    // Flutter or AGP may enable Kotlin even for a Java-only plugin.
    api("org.jetbrains.kotlin:kotlin-stdlib:2.0.0")

    debugImplementation("io.github.mimichunterz:mobileuse-sdk:$mobileUseVersion")
    debugImplementation("io.github.mimichunterz:mobileuse-flutter:$mobileUseVersion")
}

// A strict version on the App can override even a transitive strict constraint.
// Validate the selected graph only for Apps that actually consume this entry.
val entryPath = path
rootProject.allprojects {
    pluginManager.withPlugin("com.android.application") {
        configurations.matching { it.name.endsWith("RuntimeClasspath") }.configureEach {
            incoming.afterResolve {
                val components = resolutionResult.allComponents
                val includesEntry = components.any { (it.id as? ProjectComponentIdentifier)?.projectPath == entryPath }
                if (!includesEntry) return@afterResolve
                val conflict = components.asSequence().mapNotNull { it.moduleVersion }.firstOrNull {
                    it.group == "io.github.mimichunterz" && it.name.startsWith("mobileuse-") && it.version != mobileUseVersion
                }
                check(conflict == null) { "Expected MobileUse $mobileUseVersion, resolved $conflict" }
            }
        }
    }
}
