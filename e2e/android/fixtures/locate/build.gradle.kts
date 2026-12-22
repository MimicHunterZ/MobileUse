plugins {
    id("com.android.application")
    id("io.github.mimichunterz.mobileuse.xml-locate") apply false
}

android {
    namespace = "io.github.mimichunterz.mobileuse.e2e.locate"
    compileSdk = 35
    defaultConfig {
        applicationId = namespace
        minSdk = 24
        targetSdk = 35
    }
}

if (providers.gradleProperty("mobileuseLocateTagged").isPresent) {
    apply(plugin = "io.github.mimichunterz.mobileuse.xml-locate")
}

// Explicit local archives do not supply dependency metadata.
dependencies {
    debugImplementation(fileTree("libs"))
    implementation("dev.locate:legacy:1.0")
    implementation("androidx.core:core:1.13.1")
    debugImplementation("androidx.startup:startup-runtime:1.2.0")
    debugImplementation("org.lsposed.hiddenapibypass:hiddenapibypass:6.1")
    debugImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")
    debugImplementation("org.jetbrains.kotlin:kotlin-stdlib:2.1.20")
}

val sdkPath = androidComponents.sdkComponents.sdkDirectory.map { it.asFile.absolutePath }
val toolchain = layout.buildDirectory.file("e2e/android-sdk.txt")
tasks.register("writeLocateToolchain") {
    inputs.property("sdkPath", sdkPath)
    outputs.file(toolchain)
    doLast {
        toolchain.get().asFile.apply {
            parentFile.mkdirs()
            writeText(sdkPath.get())
        }
    }
}

abstract class GenerateLayout : DefaultTask() {
    @get:OutputDirectory abstract val res: DirectoryProperty

    @TaskAction fun generate() {
        res.file("layout/generated.xml").get().asFile.apply {
            parentFile.mkdirs()
            writeText("""<TextView xmlns:android="http://schemas.android.com/apk/res/android"
                android:layout_width="wrap_content" android:layout_height="wrap_content"
                android:text="Generated winner" />""")
        }
    }
}

androidComponents.onVariants(androidComponents.selector().withBuildType("debug")) { variant ->
    val generator = tasks.register<GenerateLayout>("generateFixtureLayout")
    variant.sources.res!!.addGeneratedSourceDirectory(generator, GenerateLayout::res)
}
