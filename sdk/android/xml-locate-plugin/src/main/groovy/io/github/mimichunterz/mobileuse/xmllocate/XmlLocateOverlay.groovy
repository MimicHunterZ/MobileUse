package io.github.mimichunterz.mobileuse.xmllocate

import java.security.DigestOutputStream
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream
import javax.inject.Inject
import org.gradle.api.BuildCancelledException
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.artifacts.ArtifactCollection
import org.gradle.api.artifacts.component.ModuleComponentIdentifier
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.FileSystemOperations
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.*
import org.gradle.process.ExecOperations
import org.xml.sax.SAXException

abstract class XmlLocateOverlay extends DefaultTask {
    @Input abstract Property<String> getProjectOwner()
    @Input abstract Property<String> getAaptIgnore()
    @InputFile @PathSensitive(PathSensitivity.NONE) abstract RegularFileProperty getInputManifest()
    @OutputFile abstract RegularFileProperty getOutputManifest()
    @Internal abstract ListProperty<String> getEffectiveArguments()
    @Input abstract ListProperty<String> getOverlayArguments()
    @Input abstract Property<Boolean> getCompleteLibraryGraph()
    @Input abstract ListProperty<String> getSourceLayers()
    @Internal abstract DirectoryProperty getModuleDirectory()
    @Internal abstract DirectoryProperty getSdkDirectory()
    @InputFiles @PathSensitive(PathSensitivity.RELATIVE) abstract ConfigurableFileCollection getResourceInputs()
    @InputFiles @PathSensitive(PathSensitivity.RELATIVE) abstract ConfigurableFileCollection getArtifactInputs()
    @InputFiles @PathSensitive(PathSensitivity.RELATIVE) abstract ConfigurableFileCollection getLocalArtifactInputs()
    @Internal ArtifactCollection artifactCollection
    @Internal ArtifactCollection expandedArtifacts
    @OutputDirectory abstract DirectoryProperty getOutputDirectory()
    @Inject abstract ExecOperations getExecution()
    @Inject abstract FileSystemOperations getFiles()

    @groovy.transform.Immutable
    static class Candidate {
        String origin
        String owner
        String path
        File effective
        File archive

        byte[] marked(String apk) {
            byte[] xml = effective.bytes
            if (archive != null) {
                new ZipFile(archive).withCloseable { aar ->
                    def entry = aar.getEntry(path)
                    if (entry == null) throw new IOException("Missing original layout $path")
                    aar.getInputStream(entry).withCloseable { input ->
                        XmlMarks.checkDeclarations(input, xml)
                    }
                }
            }
            return XmlMarks.mark(xml, origin, owner, path, apk)
        }
    }

    static boolean resourceXml(String path) {
        return path ==~ /res\/(?!raw(?:-|\/))[^\/]+\/[^\/]+\.xml/
    }

    static boolean supported(String path) { path ==~ /res\/layout(?:-land|-port)?\/[a-z][a-z0-9_]*\.xml/ }
    static boolean normalizedCollision(String path) { path ==~ /res\/layout(?:-land|-port)?-v1\/[a-z][a-z0-9_]*\.xml/ }

    @TaskAction void buildOverlay() {
        File output = outputDirectory.get().asFile
        files.delete { delete output }
        output.mkdirs()
        File zip = new File(output, 'overlay.zip')
        zip.withOutputStream { new ZipOutputStream(it).close() }
        File outputManifestFile = outputManifest.get().asFile
        outputManifestFile.parentFile.mkdirs()
        outputManifestFile.bytes = inputManifest.get().asFile.bytes
        try {
            if (effectiveArguments.get() != overlayArguments.get()) return
        } catch (IllegalStateException unknownArguments) {
            logger.info('MobileUse XML locate: cannot read other linker parameters; leaving resources unchanged')
            return
        }
        if (!aaptIgnore.get().isEmpty()) return
        if (!completeLibraryGraph.get() || !artifactCollection.failures.isEmpty() || !expandedArtifacts.failures.isEmpty()) {
            logger.info('MobileUse XML locate: cannot verify all Android dependency resources; leaving resources unchanged')
            return
        }
        File sdk = sdkDirectory.get().asFile
        String toolName = System.getProperty('os.name').startsWith('Windows') ? 'aapt2.exe' : 'aapt2'
        def tools = ['35.0.0', '36.0.0'].collect { new File(sdk, "build-tools/${it}/${toolName}") }
        File aapt = tools.find { it.isFile() && it.canExecute() }
        if (aapt == null) {
            logger.warn('MobileUse XML locate: tested SDK AAPT2 not installed; leaving resources unchanged')
            return
        }
        File dir = new File(temporaryDir, 'compile')
        files.delete { delete dir }
        if (!dir.mkdirs()) throw new IOException("Unable to create ${dir}")
        Map inputs
        try { inputs = scanInputs() }
        catch (SAXException | IOException unknownResource) {
            logger.info('MobileUse XML locate: unknown XML declarations; leaving resources unchanged')
            return
        }

        TreeMap<String, File> compiled = new TreeMap<>()
        for (def entry : inputs.entrySet()) {
            String apk = entry.key
            List candidates = entry.value
            if (candidates.size() != 1 || candidates[0] == null) continue
            Candidate one = candidates[0]
            byte[] tagged
            try {
                tagged = one.marked(apk)
            } catch (SAXException | IOException ex) {
                logger.info("MobileUse XML locate: skipped ${apk}: ${ex.class.simpleName}")
                continue
            }
            if (tagged != null && !compile(aapt, dir, apk, tagged, compiled)) return
        }
        if (compiled.isEmpty()) return
        if (!compile(aapt, dir, "res/values/${XmlMarks.ID}.xml", "<resources><item type=\"id\" name=\"${XmlMarks.ID}\"/></resources>\n".getBytes('UTF-8'), compiled)) return

        def staging = new File(dir, 'overlay.zip')
        staging.withOutputStream { stream ->
            new ZipOutputStream(stream).withCloseable { entries ->
                compiled.each { name, f ->
                    ZipEntry entry = new ZipEntry(name)
                    entry.time = 0
                    entries.putNextEntry(entry)
                    f.withInputStream { it.transferTo(entries) }
                    entries.closeEntry()
                }
            }
        }
        def digest = MessageDigest.getInstance('SHA-256')
        zip.withOutputStream { out ->
            staging.withInputStream { input -> input.transferTo(new DigestOutputStream(out, digest)) }
        }
        String checksum = digest.digest().encodeHex().toString()
        // The manifest stays semantically identical (including original source line numbers).
        // Its input fingerprint makes AGP relink even when only provenance lines changed.
        outputManifestFile.append("\n<!-- MobileUse debug XML sources: ${checksum} -->\n", 'UTF-8')
    }

    protected boolean compile(File aapt, File work, String path, byte[] data, Map<String, File> compiled) {
        String key = path.substring(4).replace('/', '_') + '.flat'
        File dir = new File(work, key)
        File source = new File(dir, path)
        File result = new File(dir, 'compiled')
        source.parentFile.mkdirs()
        result.mkdirs()
        source.bytes = data
        def captured = new ByteArrayOutputStream()
        def status
        try {
            status = execution.exec {
                commandLine aapt.absolutePath, 'compile', '-o', result.absolutePath, source.absolutePath
                standardOutput = captured
                errorOutput = captured
                ignoreExitValue = true
            }
        } catch (GradleException unavailable) {
            if (unavailable instanceof BuildCancelledException || Thread.currentThread().isInterrupted()) throw unavailable
            logger.info('MobileUse XML locate: AAPT2 could not start; leaving resources unchanged')
            return false
        }
        def flat = result.listFiles()?.findAll { it.isFile() && it.name.endsWith('.flat') }
        if (status.exitValue != 0 || flat?.size() != 1) {
            logger.info("MobileUse XML locate: skipping failed compiler candidate ${path}")
            return false
        }
        compiled[flat[0].name] = flat[0]
        return true
    }

    private Map<String, List> scanInputs() {
        def project = [:]
        def dependency = [:]
        def blocked = [] as Set
        def aliases = [] as Set
        def root = moduleDirectory.get().asFile.canonicalFile.toPath()
        sourceLayers.get().each { String roots ->
            def layer = [:].withDefault { [] }
            roots.readLines().each { String path ->
                File res = new File(path)
                res.listFiles()?.findAll { it.isDirectory() }?.each { folder ->
                    folder.listFiles()?.findAll { it.isFile() && it.name.endsWith('.xml') }?.each { f ->
                        def apk = "res/${folder.name}/${f.name}".toString()
                        if (!XmlLocateOverlay.resourceXml(apk)) return
                        f.withInputStream {
                            XmlMarks.recordDeclarations(it, folder.name == 'values' || folder.name.startsWith('values-'), aliases, blocked)
                        }
                        if (XmlLocateOverlay.normalizedCollision(apk)) blocked.add(apk.replace('-v1/', '/'))
                        if (!XmlLocateOverlay.supported(apk)) return
                        def canonical = f.canonicalFile.toPath()
                        def own = canonical.startsWith(root)
                        layer[apk].add(own ? new Candidate('project', projectOwner.get(),
                            root.relativize(canonical).toString().replace(File.separator, '/'), f, null) : null)
                    }
                }
            }
            layer.each { k, choices -> if (!project.containsKey(k)) project[k] = choices }
        }
        def expanded = expandedArtifacts.artifacts.groupBy { it.id.componentIdentifier }
        def archives = [:]
        artifactCollection.artifacts.each { artifact ->
            def id = artifact.id.componentIdentifier
            def matches = expanded[id]
            if (id instanceof ModuleComponentIdentifier && matches?.size() == 1) {
                archives[artifact.file.canonicalFile] = [owner: "${id.group}:${id.module}:${id.version}".toString(), root: matches.first().file]
            } else {
                archives[artifact.file.canonicalFile] = null
            }
        }
        localArtifactInputs.files.each { file -> archives.putIfAbsent(file.canonicalFile, null) }
        archives.each { File file, library ->
            if (!file.name.endsWith('.aar')) {
                if (!file.name.endsWith('.jar')) throw new IOException('Unknown Android dependency archive type')
                return
            }
            new ZipFile(file).withCloseable { aar ->
                def symbols = aar.getEntry('R.txt')
                if (symbols != null) {
                    aar.getInputStream(symbols).withReader('UTF-8') { reader ->
                        if (reader.iterator().any { it.contains(XmlMarks.ID) }) blocked.add(XmlMarks.ID)
                    }
                }
                aar.entries().each { entry ->
                    String path = entry.name
                    if (!XmlLocateOverlay.resourceXml(path)) return
                    aar.getInputStream(entry).withCloseable {
                        XmlMarks.recordDeclarations(it, path ==~ /res\/values(?:-[^\/]+)?\/[^\/]+\.xml/, aliases, blocked)
                    }
                    if (XmlLocateOverlay.normalizedCollision(path)) blocked.add(path.replace('-v1/', '/'))
                    if (!XmlLocateOverlay.supported(path) || project.containsKey(path)) return
                    File effective = library == null ? null : new File(library.root, path)
                    def candidate = effective?.isFile() ? new Candidate('aar', library.owner, path, effective, file) : null
                    dependency.computeIfAbsent(path) { [] }.add(candidate)
                }
            }
        }
        if (blocked.contains(XmlMarks.ID)) return [:]
        def selected = dependency + project
        return selected.findAll { key, ignored -> !blocked.contains(key) && !aliases.contains(key.substring(key.lastIndexOf('/') + 1, key.length() - 4)) }
    }
}
