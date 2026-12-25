"""Resolve the XML Locate marker from a staged repository or Maven Central."""
import argparse
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from bundle import VERSION

ANDROID = Path(__file__).resolve().parents[1]


def inspect(host, variant):
    apk, = (host / "build/outputs/apk" / variant).glob("*.apk")
    with ZipFile(apk) as archive:
        def tagged(name):
            data = archive.read(name)
            return b"MOBILEUSE_XML_2|" in data or "MOBILEUSE_XML_2|".encode("utf-16le") in data

        marked = [name for name in archive.namelist() if tagged(name)]
        if variant == "debug":
            if "res/layout/screen.xml" not in marked:
                raise ValueError(f"Missing XML location in {apk}")
        elif marked:
            raise ValueError(f"Unexpected XML locations in {apk}: {marked}")
        print(f"{variant} APK tagged entries: {marked}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sdk_repo", type=Path, help="Existing Android SDK Maven repository")
    parser.add_argument("--plugin-repo", type=Path, help="Default: Maven Central")
    args = parser.parse_args()
    repo = 'mavenCentral()'
    if args.plugin_repo:
        repo = f'maven {{ url = uri("{args.plugin_repo.resolve().as_uri()}") }}'
    with TemporaryDirectory() as tmp:
        host = Path(tmp)
        shutil.copytree(ANDROID / "maven-test/view/src/main", host / "src/main")
        shutil.copy(ANDROID / "maven-test/gradle.properties", host)
        (host / "settings.gradle.kts").write_text(f"""
pluginManagement {{
    repositories {{
        exclusiveContent {{
            forRepository {{ {repo} }}
            filter {{
                includeGroup("io.github.mimichunterz.mobileuse.xml-locate")
                includeGroup("io.github.mimichunterz.mobileuse")
            }}
        }}
        google()
        mavenCentral()
    }}
}}
dependencyResolutionManagement {{
    repositories {{
        maven {{ url = uri("{args.sdk_repo.resolve().as_uri()}") }}
        google()
        mavenCentral()
    }}
}}
rootProject.name = "xml-host"
""")
        (host / "build.gradle.kts").write_text(f"""
plugins {{
    id("com.android.application") version "8.11.1"
    id("io.github.mimichunterz.mobileuse.xml-locate") version "{VERSION}"
}}
android {{
    namespace = "fixture"
    compileSdk = 35
    defaultConfig {{
        applicationId = "fixture.viewhost"
        minSdk = 24
    }}
}}
dependencies {{
    debugImplementation("io.github.mimichunterz:mobileuse-sdk:{VERSION}")
}}
""")
        subprocess.run([ANDROID / "gradlew", "--max-workers=3",
                        *(["--offline"] if args.plugin_repo else []),
                        "assembleDebug", "assembleRelease"], cwd=host, check=True)
        for variant in ("debug", "release"):
            inspect(host, variant)


if __name__ == "__main__":
    main()
