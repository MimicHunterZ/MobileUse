package io.github.mimichunterz.mobileuse.eval

import com.android.build.api.artifact.ScopedArtifact
import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import com.android.build.api.variant.ScopedArtifacts
import org.gradle.api.Plugin
import org.gradle.api.Project

class EvalPlugin implements Plugin<Project> {
    void apply(Project project) {
        project.pluginManager.withPlugin('com.android.application') {
            def components = project.extensions.getByType(ApplicationAndroidComponentsExtension)
            def compilerFiles = project.configurations.detachedConfiguration(
                project.dependencies.create('org.jetbrains.kotlin:kotlin-compiler-embeddable:2.1.20')
            )
            def register = { String name, String profile ->
                def output = project.layout.buildDirectory.dir("mobileuse/eval/${profile}")
                def platform = components.sdkComponents.bootClasspath
                def version = project.android.buildToolsVersion
                def tool = components.sdkComponents.sdkDirectory.map { it.file("build-tools/${version}/lib/d8.jar") }
                project.tasks.register(name, EvalProfile) {
                    compiler.from(compilerFiles)
                    boot.from(platform)
                    d8.set(tool)
                    destination.set(output)
                }
            }
            components.onVariants(components.selector().withBuildType('debug')) { variant ->
                if (!project.tasks.names.contains('prepareMobileUseEval')) {
                    register('prepareMobileUseEval', 'platform')
                }
                def task = register("prepare${variant.name.capitalize()}MobileUseEval", variant.name)
                def apk = variant.artifacts.get(SingleArtifact.APK.INSTANCE)
                def loader = variant.artifacts.getBuiltArtifactsLoader()
                task.configure {
                    apkDirectory.set(apk)
                    apkLoader.set(loader)
                }
                variant.artifacts.forScope(ScopedArtifacts.Scope.ALL).use(task)
                    .toGet(ScopedArtifact.CLASSES.INSTANCE, { it.jars }, { it.directories })
            }
        }
    }
}
