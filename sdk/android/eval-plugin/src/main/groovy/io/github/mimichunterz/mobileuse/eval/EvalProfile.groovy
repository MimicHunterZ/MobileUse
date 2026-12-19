package io.github.mimichunterz.mobileuse.eval

import com.android.build.api.variant.BuiltArtifactsLoader
import groovy.json.JsonOutput
import org.gradle.api.DefaultTask
import org.gradle.api.file.*
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.*

import javax.inject.Inject
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

abstract class EvalProfile extends DefaultTask {
    @Classpath abstract ConfigurableFileCollection getCompiler()
    @Classpath abstract ConfigurableFileCollection getBoot()
    @InputFile abstract RegularFileProperty getD8()
    @Internal abstract Property<BuiltArtifactsLoader> getApkLoader()
    @Optional @InputDirectory abstract DirectoryProperty getApkDirectory()
    @Classpath abstract ListProperty<RegularFile> getJars()
    @Classpath abstract ListProperty<Directory> getDirectories()
    @OutputDirectory abstract DirectoryProperty getDestination()
    @Inject abstract FileSystemOperations getFs()

    @TaskAction void export() {
        def output = destination.get().asFile
        def manifest = new File(output, 'profile.json')
        def config = [
            compiler: compiler.files*.absolutePath,
            boot: boot.files*.absolutePath,
            d8: d8.get().asFile.absolutePath,
        ]
        def revision = UUID.randomUUID().toString()
        def snapshot = new File(output, revision)
        def pending = new File(output, "${revision}.json")
        try {
            if (apkDirectory.present) {
                def artifacts = apkLoader.get().load(apkDirectory.get())
                if (!artifacts?.elements) throw new IllegalStateException('No APK for eval')
                config.apkDigests = artifacts.elements.collect { EvalProfile.sha256(new File(it.outputFile)) }
                config.classpath = snapshotClasses(snapshot)
                config.revision = revision
            } else {
                config.classpath = [compiler.files.find { it.name.startsWith('kotlin-stdlib-') }.absolutePath]
            }
            pending.setText(JsonOutput.toJson(config), 'UTF-8')
            Files.move(pending.toPath(), manifest.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (Exception failure) {
            fs.delete { delete pending, snapshot }
            throw failure
        }
        // Compilers using the previous snapshot check the manifest again before sending any code.
        fs.delete { delete output.listFiles().findAll { it.directory && it.name != revision && it.name ==~ /[0-9a-f-]{36}/ } }
        logger.lifecycle("MUSE_EVAL_BUILD=${manifest}")
    }

    private List<String> snapshotClasses(File output) {
        def inputs = (directories.get() + jars.get())*.asFile
        def entries = []
        fs.copy { spec ->
            spec.into(output)
            inputs.eachWithIndex { file, index ->
                spec.from(file) { into index.toString() }
                def entry = new File(output, index.toString())
                entries << (file.directory ? entry : new File(entry, file.name))
            }
        }
        if (entries.any { !it.exists() }) throw new IllegalStateException('Missing compiled eval classes')
        entries*.absolutePath
    }

    private static String sha256(File apk) {
        def digest = MessageDigest.getInstance('SHA-256')
        apk.eachByte(8192) { bytes, count -> digest.update(bytes, 0, count) }
        digest.digest().encodeHex().toString()
    }
}
