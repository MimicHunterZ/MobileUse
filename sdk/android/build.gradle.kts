import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.dsl.LibraryExtension
import com.android.build.api.variant.LibraryAndroidComponentsExtension
import org.gradle.jvm.tasks.Jar
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion
import org.jetbrains.kotlin.gradle.tasks.KotlinJvmCompile

plugins {
    id("com.android.library") version "8.11.1" apply false
    id("com.android.application") version "8.11.1" apply false
    kotlin("plugin.compose") version "2.2.21" apply false
    kotlin("jvm") version "2.2.21" apply false
    kotlin("android") version "2.2.21" apply false
}

val mobileUseVersion = file("../../VERSION").readText().trim()
subprojects {
    tasks.withType<KotlinJvmCompile>().configureEach {
        compilerOptions.jvmTarget.set(JvmTarget.JVM_17)
    }
    group = "io.github.mimichunterz"
    version = mobileUseVersion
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

// Only stage to disk. The portal bundle is signed separately, outside Gradle.
val staging = providers.gradleProperty("centralStaging").map { file(it) }
    .orElse(layout.buildDirectory.dir("central").map { it.asFile })
val stageXmlLocate by tasks.registering(GradleBuild::class) {
    dir = file("xml-locate-plugin")
    startParameter.projectProperties = mapOf("xmlLocateStaging" to staging.get().absolutePath)
    tasks = listOf("test", "validatePlugins", "publishAllPublicationsToStagingRepository")
}
val stageSdk by tasks.registering {
    group = "publishing"
}
tasks.register("stageCentral") {
    dependsOn(stageXmlLocate, stageSdk)
    group = "publishing"
}
configure(listOf("sdk", "core", "transport", "compose", "protocol", "flutter").map { project(":mobileuse-$it") }) {
    // Keep published metadata and dependencies readable by Kotlin 2.0 hosts.
    tasks.withType<KotlinJvmCompile>().configureEach {
        compilerOptions {
            languageVersion.set(KotlinVersion.KOTLIN_2_0)
            apiVersion.set(KotlinVersion.KOTLIN_2_0)
        }
    }
    apply(plugin = "maven-publish")
    val protocol = name == "mobileuse-protocol"
    plugins.withId(if (protocol) "org.jetbrains.kotlin.jvm" else "org.jetbrains.kotlin.android") {
        dependencies.add("api", "org.jetbrains.kotlin:kotlin-stdlib:2.0.0")
    }
    if (protocol) {
        plugins.withId("org.jetbrains.kotlin.jvm") {
            extensions.configure<JavaPluginExtension> {
                withSourcesJar()
            }
        }
    } else {
        plugins.withId("com.android.library") {
            extensions.configure<LibraryExtension> {
                publishing.singleVariant("release") {
                    withSourcesJar()
                }
            }
        }
    }
    // Kotlin-only modules have no Java sources for the JDK doclet.
    val guide = tasks.register<Jar>("centralGuide") {
        archiveClassifier.set("javadoc")
        from(rootProject.file("central/index.html")) { filter { it.replace("VERSION", project.version.toString()) } }
        from(rootProject.file("../../LICENSE"))
    }
    extensions.configure<PublishingExtension> {
        repositories.maven {
            name = "staging"
            url = staging.get().toURI()
        }
        publications.create<MavenPublication>("central") {
            artifact(guide)
            val module = project.name
            val publication = this
            project.components.all {
                if (name == (if (protocol) "java" else "release")) publication.from(this)
            }
            pom {
                name.set(module)
                description.set("MobileUse Android debug tooling ($module)")
                url.set("https://github.com/MimicHunterZ/MobileUse")
                licenses {
                    license {
                        name.set("Apache License, Version 2.0")
                        url.set("https://www.apache.org/licenses/LICENSE-2.0.txt")
                    }
                }
                developers {
                    developer {
                        id.set("MimicHunterZ")
                        name.set("MimicHunterZ")
                        url.set("https://github.com/MimicHunterZ")
                    }
                }
                scm {
                    connection.set("scm:git:https://github.com/MimicHunterZ/MobileUse.git")
                    developerConnection.set("scm:git:ssh://git@github.com/MimicHunterZ/MobileUse.git")
                    url.set("https://github.com/MimicHunterZ/MobileUse")
                }
            }
        }
    }
    val publishPath = "$path:publishCentralPublicationToStagingRepository"
    stageSdk.configure { dependsOn(publishPath) }
}
