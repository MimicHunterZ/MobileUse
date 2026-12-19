package io.github.mimichunterz.mobileuse.xmllocate

import java.nio.file.Path
import java.util.zip.ZipFile
import org.gradle.api.artifacts.ArtifactCollection
import org.gradle.api.artifacts.component.ModuleComponentIdentifier

final class XmlLayoutSources {
    private final Set<String> blocked = [] as Set
    private final Set<String> aliases = [] as Set
    private final Map<String, Candidate> project = [:]
    private final Map<String, Candidate> dependencies = [:]

    @groovy.transform.Immutable
    private static class Library {
        String owner
        File root
    }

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

    private static boolean resourceXml(String path) {
        return path ==~ /res\/(?!raw(?:-|\/))[^\/]+\/[^\/]+\.xml/
    }

    private static boolean supported(String path) { path ==~ /res\/layout(?:-land|-port)?\/[a-z][a-z0-9_]*\.xml/ }
    private static boolean normalizedCollision(String path) { path ==~ /res\/layout(?:-land|-port)?-v1\/[a-z][a-z0-9_]*\.xml/ }

    Map<String, Candidate> select(File module, String owner, List<String> layers,
                                  ArtifactCollection originals, ArtifactCollection expanded, Set<File> local) {
        Path root = module.canonicalFile.toPath()
        for (String paths : layers) {
            Map<String, Candidate> layer = [:]
            for (String path : paths.readLines()) scanDirectory(new File(path), root, owner, layer)
            // AGP lists higher-priority layers first. An uncertain winner still shadows lower layers.
            layer.each { key, candidate -> if (!project.containsKey(key)) project[key] = candidate }
        }
        libraries(originals, expanded, local).each { file, library -> scanArchive(file, library) }
        if (blocked.contains(XmlMarks.ID)) return [:]
        return (dependencies + project).findAll { path, candidate ->
            candidate != null && !blocked.contains(path) && !aliases.contains(path.substring(path.lastIndexOf('/') + 1, path.length() - 4))
        }
    }

    private static Map<File, Library> libraries(ArtifactCollection originals, ArtifactCollection expanded, Set<File> local) {
        def directories = expanded.artifacts.groupBy { it.id.componentIdentifier }
        Map<File, Library> result = [:]
        for (def artifact : originals.artifacts) {
            def id = artifact.id.componentIdentifier
            def matches = directories[id]
            result[artifact.file.canonicalFile] = id instanceof ModuleComponentIdentifier && matches?.size() == 1 ?
                new Library("${id.group}:${id.module}:${id.version}".toString(), matches.first().file) : null
        }
        for (File file : local) result.putIfAbsent(file.canonicalFile, null)
        return result
    }

    private void scanDirectory(File res, Path root, String owner, Map<String, Candidate> layer) {
        for (File folder : res.listFiles() ?: []) {
            if (!folder.isDirectory()) continue
            for (File file : folder.listFiles() ?: []) {
                if (!file.isFile()) continue
                String apk = "res/${folder.name}/${file.name}"
                if (!resourceXml(apk)) continue
                file.withInputStream { record(apk, it) }
                if (!supported(apk)) continue
                Path source = file.canonicalFile.toPath()
                layer[apk] = source.startsWith(root) && !layer.containsKey(apk) ?
                    new Candidate('project', owner, root.relativize(source).toString().replace(File.separator, '/'), file, null) : null
            }
        }
    }

    private void scanArchive(File file, Library library) {
        if (file.name.endsWith('.jar')) return
        if (!file.name.endsWith('.aar')) throw new IOException('Unknown Android dependency archive type')
        new ZipFile(file).withCloseable { aar ->
            def symbols = aar.getEntry('R.txt')
            if (symbols != null) {
                aar.getInputStream(symbols).withReader('UTF-8') { reader ->
                    if (reader.iterator().any { it.contains(XmlMarks.ID) }) blocked.add(XmlMarks.ID)
                }
            }
            for (def entry : aar.entries()) {
                String path = entry.name
                if (!resourceXml(path)) continue
                aar.getInputStream(entry).withCloseable { record(path, it) }
                if (!supported(path) || project.containsKey(path)) continue
                File effective = library == null ? null : new File(library.root, path)
                dependencies[path] = effective?.isFile() && !dependencies.containsKey(path) ?
                    new Candidate('aar', library.owner, path, effective, file) : null
            }
        }
    }

    private void record(String path, InputStream stream) {
        XmlMarks.recordDeclarations(stream, path ==~ /res\/values(?:-[^\/]+)?\/[^\/]+\.xml/, aliases, blocked)
        if (normalizedCollision(path)) blocked.add(path.replace('-v1/', '/'))
    }
}
