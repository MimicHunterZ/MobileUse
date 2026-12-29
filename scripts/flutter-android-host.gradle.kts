// Appended by flutter-android-host.sh to generated test apps only.
val expectedCompiler = providers.gradleProperty("hostCompiler").get()
val hostStdlib = providers.gradleProperty("hostStdlib").get()
val engine = providers.gradleProperty("hostEngine").get()
val hostSdk = androidComponents.sdkComponents.sdkDirectory
val hostTools = android.buildToolsVersion
val hostPlatform = android.compileSdk
val agp = androidComponents.pluginVersion
check("${agp.major}.${agp.minor}.${agp.micro}" == providers.gradleProperty("hostAgp").get()) { "$agp" }
val builtin = providers.gradleProperty("android.builtInKotlin").orNull == "true"
check(plugins.hasPlugin("org.jetbrains.kotlin.android") != builtin) { "Unexpected App KGP, built-in=$builtin" }
if (hostStdlib != "default") {
    dependencies { implementation("org.jetbrains.kotlin:kotlin-stdlib:$hostStdlib") }
}

// Observe the compiler Gradle actually resolves. Do not make the plugin resolve one just to check it.
val appCompiler = objects.property(String::class.java)
rootProject.subprojects {
    val host = name
    configurations.matching { it.name.startsWith("kotlin", ignoreCase = true) }.configureEach {
        incoming.afterResolve {
            for (id in resolutionResult.allComponents.mapNotNull { it.moduleVersion }) {
                if (id.group != "org.jetbrains.kotlin" || id.name != "kotlin-compiler-embeddable") continue
                check(id.version == expectedCompiler) { "$host resolved $id, expected $expectedCompiler" }
                if (host == "app") appCompiler.set(id.version)
            }
        }
    }
}

tasks.named("preBuild") {
    doFirst {
        val plugin = findProject(":mobileuse_flutter") ?: return@doFirst
        val deps = plugin.configurations.getByName("debugImplementation").dependencies
        check(deps.map { "${it.group}:${it.name}" }.sorted() == listOf(
            "io.github.mimichunterz:mobileuse-flutter", "io.github.mimichunterz:mobileuse-sdk"
        )) { "Unexpected Debug dependencies: $deps" }
        if (builtin) check(!plugin.plugins.hasPlugin("org.jetbrains.kotlin.android"))
    }
}

tasks.matching { it.name == "assembleDebug" }.configureEach {
    doLast {
        val withSdk = rootProject.file("mobileuse-repo.txt").exists()
        check(appCompiler.orNull == expectedCompiler) { "No App compiler detected" }
        val kotlinTask = findProject(":mobileuse_flutter")?.tasks?.findByName("compileDebugKotlin")
        check(kotlinTask == null || kotlinTask.state.noSource) { "Plugin compiled Kotlin sources" }
        val graphs = listOf("debugCompileClasspath", "debugRuntimeClasspath", "releaseCompileClasspath", "releaseRuntimeClasspath")
        val versions = graphs.map { name ->
            val graph = configurations.getByName(name).incoming.resolutionResult
            val missing = graph.allDependencies.filterIsInstance<org.gradle.api.artifacts.result.UnresolvedDependencyResult>()
            check(missing.isEmpty()) { "$name unresolved: $missing" }
            val includesPlugin = graph.allComponents.any {
                (it.id as? ProjectComponentIdentifier)?.projectPath == ":mobileuse_flutter"
            }
            val debug = name.startsWith("debug")
            check(includesPlugin == (withSdk && debug)) { "$name MobileUse: $includesPlugin" }
            val modules = graph.allComponents.mapNotNull { it.moduleVersion }
            val mobileUse = modules.filter { it.group == "io.github.mimichunterz" }
            check(mobileUse.isNotEmpty() == (withSdk && name == "debugRuntimeClasspath")) { "$name: $mobileUse" }
            val embedding = modules.single { it.group == "io.flutter" && it.name.startsWith("flutter_embedding_") }
            check(embedding.version == "1.0.0-$engine") { "$name unexpected embedding $embedding" }
            val version = modules.single { it.group == "org.jetbrains.kotlin" && it.name == "kotlin-stdlib" }.version
            check(version.substringBefore('.').toInt() >= 2)
            if (hostStdlib != "default") check(version == hostStdlib) { "$name expected stdlib $hostStdlib, resolved $version" }
            "$agp compiler $expectedCompiler built-in $builtin $name kotlin-stdlib $version $embedding"
        }
        rootProject.file("versions.txt").writeText(versions.joinToString("\n", postfix = "\n"))
        val sdk = hostSdk.get().asFile
        rootProject.file("d8.path").writeText("$sdk/build-tools/$hostTools/lib/d8.jar")
        rootProject.file("platform.path").writeText("$sdk/platforms/android-$hostPlatform/android.jar")
    }
}
