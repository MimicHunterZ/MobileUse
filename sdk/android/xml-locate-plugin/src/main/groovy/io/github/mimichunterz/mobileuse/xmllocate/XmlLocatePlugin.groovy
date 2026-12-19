package io.github.mimichunterz.mobileuse.xmllocate

import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import com.android.build.api.variant.GeneratesApk
import com.android.build.api.artifact.SingleArtifact
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.type.ArtifactTypeDefinition
import org.gradle.api.artifacts.FileCollectionDependency
import org.gradle.api.artifacts.component.ProjectComponentIdentifier
import org.gradle.api.artifacts.result.ResolvedDependencyResult

class XmlLocatePlugin implements Plugin<Project> {
    void apply(Project project) {
        project.pluginManager.withPlugin('com.android.application') {
            def components = project.extensions.getByType(ApplicationAndroidComponentsExtension)
            def version = components.pluginVersion
            if (version.preview != 0 || ![ [8, 11, 1], [9, 4, 0] ].contains([version.major, version.minor, version.micro])) {
                project.logger.warn("MobileUse XML locate: AGP ${version} not verified; leaving resources unchanged")
                return
            }
            boolean unsupportedPackaging = false
            components.finalizeDsl { dsl ->
                unsupportedPackaging = (version.major == 8 && dsl.androidResources.namespaced) || !dsl.dynamicFeatures.isEmpty() ||
                    !dsl.androidResources.additionalParameters.isEmpty()
            }
            components.onVariants(components.selector().withBuildType('debug')) { variant ->
                // The method on the stable GeneratesApk interface returns AndroidResources.
                def options = ((GeneratesApk) variant).getAndroidResources()
                if (options.dataBinding || unsupportedPackaging) {
                    project.logger.info("MobileUse XML locate: leaving ${variant.name} unchanged (Data Binding or unverified resource packaging)")
                    return
                }
                def layers = variant.sources.res?.all
                if (layers == null) return
                def archives = variant.runtimeConfiguration.incoming.artifactView {
                    lenient = true
                    attributes { attribute(ArtifactTypeDefinition.ARTIFACT_TYPE_ATTRIBUTE, 'aar') }
                }.artifacts
                def expanded = variant.runtimeConfiguration.incoming.artifactView {
                    lenient = true
                    attributes { attribute(ArtifactTypeDefinition.ARTIFACT_TYPE_ATTRIBUTE, 'android-exploded-aar') }
                }.artifacts
                def graph = variant.runtimeConfiguration.incoming.resolutionResult.rootComponent
                def localArchives = variant.runtimeConfiguration.allDependencies.withType(FileCollectionDependency).collect { it.files }
                def sdk = components.sdkComponents.sdkDirectory
                def environmentIgnore = project.providers.environmentVariable("ANDROID_AAPT_IGNORE").orElse("")
                def owner = project.path
                def moduleDir = project.layout.projectDirectory
                def out = project.layout.buildDirectory.dir("mobileuse/xml-locate/${variant.name}")
                def linkerPath = out.get().file('overlay.zip').asFile.absolutePath
                List<String> ourArguments = ['-R', linkerPath]
                def task = project.tasks.register("generate${variant.name.capitalize()}MobileUseXmlLocate", XmlLocateOverlay) {
                    moduleDirectory.set(moduleDir)
                    projectOwner.set(owner)
                    aaptIgnore.set(environmentIgnore)
                    resourceInputs.from(layers)
                    sourceLayers.set(layers.map { sets -> sets.collect { dirs -> dirs.collect { d -> d.asFile.absolutePath }.sort().join('\n') } })
                    artifactCollection = archives
                    expandedArtifacts = expanded
                    artifactInputs.from(archives.artifactFiles, expanded.artifactFiles)
                    localArtifactInputs.from(localArchives)
                    completeLibraryGraph.set(graph.map { root -> hasOnlyPublishedDependencies(root) })
                    sdkDirectory.set(sdk)
                    outputDirectory.set(out)
                    effectiveArguments.set(options.aaptAdditionalParameters)
                    overlayArguments.set(ourArguments)
                    outputs.upToDateWhen { false } // Other plugins' lazy linker inputs cannot be declared without creating a self-cycle.
                }
                // Only the path is needed to evaluate our argument provider, not the task's result.
                // It still carries the task dependency to the resource linker.
                options.aaptAdditionalParameters.addAll(task.map { ourArguments })
                variant.artifacts.use(task).wiredWithFiles({ it.inputManifest }, { it.outputManifest })
                    .toTransform(SingleArtifact.MERGED_MANIFEST.INSTANCE)
            }
        }
    }
    private static boolean hasOnlyPublishedDependencies(root) {
        Set seen = [root.id] as Set
        def todo = [root]
        while (!todo.isEmpty()) {
            for (def edge : todo.remove(todo.size() - 1).dependencies) {
                if (!(edge instanceof ResolvedDependencyResult)) return false
                def dependency = edge.selected
                if (dependency.id instanceof ProjectComponentIdentifier && dependency.id != root.id) return false
                if (seen.add(dependency.id)) todo.add(dependency)
            }
        }
        return true
    }

}
