"""Validate the XML Locate implementation and marker in the shared Central repository."""
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import ZipFile

GROUP = "io.github.mimichunterz.mobileuse"
PLUGIN = GROUP + ".xml-locate"
MODULE = "mobileuse-xml-locate"
ARCHIVES = {
    ".jar": f"META-INF/gradle-plugins/{PLUGIN}.properties",
    "-sources.jar": GROUP.replace(".", "/") + "/xmllocate/XmlLocatePlugin.groovy",
    "-javadoc.jar": "index.html",
}


def modules(repo, version):
    for group, name, kind in [(GROUP, MODULE, "jar"), (PLUGIN, PLUGIN + ".gradle.plugin", "pom")]:
        base = repo / group.replace(".", "/") / name / version / f"{name}-{version}"
        yield group, name, kind, base


def artifacts(repo, version):
    for _, _, kind, base in modules(repo, version):
        yield Path(f"{base}.pom")
        if kind == "jar":
            yield Path(f"{base}.module")
            for suffix in ARCHIVES:
                yield Path(f"{base}{suffix}")


def check_repository(repo, version):
    for group, name, kind, base in modules(repo, version):
        path = Path(f"{base}.pom")
        pom = ET.parse(path).getroot()
        for element in pom.iter():
            element.tag = element.tag.split("}")[-1]

        def gav(node):
            return tuple(node.findtext(key) for key in ("groupId", "artifactId", "version"))

        if gav(pom) != (group, name, version) or pom.findtext("packaging", "jar") != kind:
            raise ValueError(f"Invalid coordinates in {path}")
        for field in ("name", "description", "url", "licenses/license/url", "developers/developer/name", "scm/url"):
            if not pom.findtext(field):
                raise ValueError(f"{name}: missing {field}")
        expected = [(GROUP, MODULE, version)] if kind == "pom" else []
        if [gav(d) for d in pom.findall("dependencies/dependency")] != expected:
            raise ValueError(f"Unexpected dependencies in {path}")
        if kind == "pom":
            continue
        for suffix, required in ARCHIVES.items():
            path = Path(f"{base}{suffix}")
            with ZipFile(path) as archive:
                if not archive.read(required) or not archive.read("LICENSE"):
                    raise ValueError(f"Incomplete archive {path}")
