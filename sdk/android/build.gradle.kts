import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.LibraryAndroidComponentsExtension
import org.gradle.jvm.tasks.Jar

plugins {
    id("com.android.library") version "8.11.1" apply false
    id("com.android.application") version "8.11.1" apply false
    kotlin("plugin.compose") version "2.1.20" apply false
    kotlin("jvm") version "2.1.20" apply false
    kotlin("android") version "2.1.20" apply false
}

subprojects {
    group = "io.github.mimichunterz"
    version = "0.1.0"
}

// Exercise explicit AAR/JAR consumption. Using project() would deliberately skip the marker.
if (providers.gradleProperty("mobileuseLocateFixture").isPresent) {
    val archives = files()
    tasks.register<Sync>("stageLocateSdk") {
        from(archives)
        into(layout.buildDirectory.dir("locate-sdk"))
    }
    listOf(":mobileuse-sdk", ":mobileuse-core", ":mobileuse-transport").map(::project).forEach { library ->
        library.plugins.withId("com.android.library") {
            val components = library.extensions.getByType<LibraryAndroidComponentsExtension>()
            components.onVariants(components.selector().withBuildType("debug")) {
                archives.from(it.artifacts.get(SingleArtifact.AAR))
            }
        }
    }
    val protocol = project(":mobileuse-protocol")
    protocol.plugins.withId("org.jetbrains.kotlin.jvm") {
        archives.from(protocol.tasks.named<Jar>("jar").flatMap { it.archiveFile })
    }
}
