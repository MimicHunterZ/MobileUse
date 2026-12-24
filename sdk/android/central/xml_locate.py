"""Stage, verify and sign only the Android XML Locate plugin from sdk/android.

    ./gradlew -p xml-locate-plugin -PxmlLocateStaging="$REPO" test validatePlugins publishAllPublicationsToStagingRepository
    python3 central/check_xml_locate.py build/central --plugin-repo "$REPO"
    python3 central/xml_locate.py "$REPO" bundle.zip --key "$SIGNING_FINGERPRINT"

Use a fresh absolute REPO directory. build/central supplies existing Android SDK
dependencies for the host only. Omit --plugin-repo to check public resolution.
"""
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import ZipFile

import bundle

GROUP = bundle.GROUP + ".mobileuse"
PLUGIN = GROUP + ".xml-locate"
MODULE = "mobileuse-xml-locate"
VERSION = bundle.VERSION


def artifacts(repo):
    for group, name, kind in [(GROUP, MODULE, "jar"), (PLUGIN, PLUGIN + ".gradle.plugin", "pom")]:
        base = repo / group.replace(".", "/") / name / VERSION / f"{name}-{VERSION}"
        path = Path(f"{base}.pom")
        pom = ET.parse(path).getroot()
        for element in pom.iter():
            element.tag = element.tag.split("}")[-1]

        def gav(node):
            return tuple(node.findtext(key) for key in ("groupId", "artifactId", "version"))

        if gav(pom) != (group, name, VERSION) or pom.findtext("packaging", "jar") != kind:
            raise ValueError(f"Invalid coordinates in {path}")
        for field in ("name", "description", "url", "licenses/license/url", "developers/developer/name", "scm/url"):
            if not pom.findtext(field):
                raise ValueError(f"{name}: missing {field}")
        expected = [(GROUP, MODULE, VERSION)] if kind == "pom" else []
        if [gav(d) for d in pom.findall("dependencies/dependency")] != expected:
            raise ValueError(f"Unexpected dependencies in {path}")
        yield path
        if kind == "pom":
            continue
        yield Path(f"{base}.module")
        for suffix, required in [
            (".jar", f"META-INF/gradle-plugins/{PLUGIN}.properties"),
            ("-sources.jar", GROUP.replace(".", "/") + "/xmllocate/XmlLocatePlugin.groovy"),
            ("-javadoc.jar", "index.html"),
        ]:
            path = Path(f"{base}{suffix}")
            with ZipFile(path) as archive:
                if not archive.read(required) or not archive.read("LICENSE"):
                    raise ValueError(f"Incomplete archive {path}")
            yield path


if __name__ == "__main__":
    bundle.main(artifacts, __doc__)
