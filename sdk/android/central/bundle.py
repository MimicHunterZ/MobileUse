r"""Check a file repository and sign a Central Portal ZIP. No upload.

From sdk/android, after release authorization, with a registered namespace,
published signing key and Central Portal bearer token:

    ./gradlew stageCentral
    python3 central/bundle.py build/central bundle.zip --key "$SIGNING_FINGERPRINT"

Upload for manual validation only (https://central.sonatype.org/publish/publish-portal-api/):

    curl --fail-with-body -H "Authorization: Bearer $CENTRAL_TOKEN" -F bundle=@bundle.zip \
        'https://central.sonatype.com/api/v1/publisher/upload?publishingType=USER_MANAGED'

After VALIDATED and explicit release approval, use the returned deployment ID:

    curl --fail-with-body -X POST -H "Authorization: Bearer $CENTRAL_TOKEN" \
        "https://central.sonatype.com/api/v1/publisher/deployment/$DEPLOYMENT_ID"
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED

import xml_locate

GROUP = "io.github.mimichunterz"
VERSION = (Path(__file__).resolve().parents[3] / "VERSION").read_text().strip()
STDLIB = "2.0.0"
DEPS = {
    "sdk": {"core": "compile", "transport": "runtime"},
    "core": {"protocol": "compile"},
    "transport": {"protocol": "runtime", "core": "runtime"},
    "compose": {"core": "compile"},
    "flutter": {"core": "compile"},
    "protocol": {},
}


def artifacts(repo):
    """Enumerate the complete publication by coordinate, independent of files on disk."""
    yield from sdk_artifacts(repo)
    yield from xml_locate.artifacts(repo, VERSION)


def sdk_modules(repo):
    for module, edges in DEPS.items():
        name = f"mobileuse-{module}"
        base = repo / GROUP.replace(".", "/") / name / VERSION / f"{name}-{VERSION}"
        kind = "jar" if module == "protocol" else "aar"
        yield name, base, kind, edges


def sdk_artifacts(repo):
    for _, base, kind, _ in sdk_modules(repo):
        for suffix in (f".{kind}", ".module", ".pom", "-sources.jar", "-javadoc.jar"):
            yield Path(f"{base}{suffix}")


def check_metadata(jar):
    # All SDK modules are Kotlin-only, including nested and synthetic classes.
    with ZipFile(jar) as archive:
        classes = [name.removesuffix(".class").replace("/", ".") for name in archive.namelist() if name.endswith(".class")]
    if not classes:
        raise ValueError(f"{jar}: no Kotlin classes")
    output = subprocess.check_output(["javap", "-v", "-classpath", jar, *classes], text=True)
    metadata = [line.strip() for line in output.splitlines() if line.strip().startswith("mv=[")]
    if len(metadata) != len(classes):
        raise ValueError(f"{jar}: found {len(metadata)} Kotlin metadata versions for {len(classes)} classes")
    for name, version in zip(classes, metadata):
        if version != "mv=[2,0,0]":
            raise ValueError(f"{jar}: {name} has unexpected Kotlin metadata {version}")
    return len(classes)


def check_flutter(aar, jar):
    if any(n.startswith(("libs/", "jni/", "io/flutter/")) for n in aar.namelist()):
        raise ValueError(f"{aar.filename}: unexpected embedded library")
    package = GROUP + ".mobileuse"
    with ZipFile(jar) as classes:
        names = set(classes.namelist())
        if any(n.startswith("io/flutter/") for n in names):
            raise ValueError(f"{jar}: bundled Flutter embedding")
        for service, provider in [("NodeProvider", "FlutterProvider"), ("FlutterEvalService", "AndroidFlutterEvalService")]:
            name = f"META-INF/services/{package}.core.{service}"
            expected = f"{package}.flutter.{provider}"
            if (name not in names or classes.read(name).decode().strip() != expected
                    or expected.replace(".", "/") + ".class" not in names):
                raise ValueError(f"{jar}: invalid service {name}")


def check_dependencies(base, pom, edges):
    kotlin = "org.jetbrains.kotlin"
    dependencies = pom.findall("dependencies/dependency")
    if any(d.findtext("groupId") == "io.flutter" for d in dependencies):
        raise ValueError(f"{base}: published Flutter embedding in POM")
    actual = {d.findtext("artifactId"): (d.findtext("scope"), d.findtext("version"))
              for d in dependencies if d.findtext("groupId") == GROUP}
    if actual != {f"mobileuse-{k}": (v, VERSION) for k, v in edges.items()}:
        raise ValueError(f"{base}: incorrect POM dependencies {actual}")
    deps = [(d.findtext("version"), d.findtext("scope"))
            for d in dependencies
            if d.findtext("groupId") == kotlin and d.findtext("artifactId") == "kotlin-stdlib"]
    if deps != [(STDLIB, "compile")]:
        raise ValueError(f"{base}: unexpected POM stdlib {deps}")
    metadata = json.loads(Path(f"{base}.module").read_text())
    component = metadata["component"]
    if (component["group"], component["module"], component["version"]) != (GROUP, pom.findtext("artifactId"), VERSION):
        raise ValueError(f"{base}: incorrect Gradle coordinates")
    variants = metadata["variants"]
    if any(d["group"] == "io.flutter" for v in variants for d in v.get("dependencies", [])):
        raise ValueError(f"{base}: published Flutter embedding in module metadata")
    for usage in ("java-api", "java-runtime"):
        variant, = (v for v in variants if v["attributes"].get("org.gradle.usage") == usage
                    and v["attributes"].get("org.gradle.category") == "library")
        versions = [d["version"] for d in variant["dependencies"]
                    if d["group"] == kotlin and d["module"] == "kotlin-stdlib"]
        if versions != [{"requires": STDLIB}]:
            raise ValueError(f"{base}: unexpected {usage} stdlib {versions}")
        actual = {d["module"]: d["version"] for d in variant["dependencies"] if d["group"] == GROUP}
        expected = {f"mobileuse-{k}": {"requires": VERSION} for k, scope in edges.items()
                    if usage == "java-runtime" or scope == "compile"}
        if actual != expected:
            raise ValueError(f"{base}: incorrect {usage} dependencies {actual}")


def check_classes(path):
    if path.suffix == ".jar":
        return check_metadata(path)
    with tempfile.TemporaryDirectory() as tmp, ZipFile(path) as aar:
        jar = Path(tmp) / f"{path.stem}.jar"
        jar.write_bytes(aar.read("classes.jar"))
        if path.name.startswith("mobileuse-flutter-"):
            check_flutter(aar, jar)
        return check_metadata(jar)


def check_repository(repo):
    for name, base, kind, edges in sdk_modules(repo):
        pom = ET.parse(f"{base}.pom").getroot()
        for element in pom.iter():
            element.tag = element.tag.split("}")[-1]
        for field, expected in [
            ("groupId", GROUP), ("artifactId", name), ("version", VERSION), ("packaging", kind)
        ]:
            if pom.findtext(field, "jar" if field == "packaging" else None) != expected:
                raise ValueError(f"{name}: invalid {field}")
        for field in ("name", "description", "url", "licenses/license/url", "developers/developer/name", "scm/url"):
            if not pom.findtext(field):
                raise ValueError(f"{name}: missing {field}")
        check_dependencies(base, pom, edges)
        count = check_classes(Path(f"{base}.{kind}"))
        print(f"{base.name}: Kotlin metadata 2.0.0 ({count} classes) and stdlib {STDLIB} (POM, java-api, java-runtime)")
    for path in sdk_artifacts(repo):
        if path.suffix in (".jar", ".aar"):
            with ZipFile(path) as archive:
                if not any(n.endswith((".kt", ".class", "classes.jar", "index.html")) for n in archive.namelist()):
                    raise ValueError(f"Empty {path}")
    xml_locate.check_repository(repo, VERSION)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--key", required=True, help="GPG signing key fingerprint")
    args = parser.parse_args()
    check_repository(args.repository)
    paths = list(artifacts(args.repository))
    # Only create a deliverable once every signature and checksum has passed.
    output = io.BytesIO()
    with tempfile.TemporaryDirectory() as temp, ZipFile(output, "w", ZIP_DEFLATED) as bundle:
        for path in paths:
            signature = Path(temp) / (path.name + ".asc")
            subprocess.run(["gpg", "--armor", "--local-user", args.key, "--output", signature,
                            "--detach-sign", path], check=True)
            verification = subprocess.run(["gpg", "--verify", signature, path], stderr=subprocess.PIPE)
            if verification.returncode:
                raise ValueError(verification.stderr.decode(errors="replace"))
            entry = path.relative_to(args.repository).as_posix()
            data = path.read_bytes()
            bundle.writestr(entry, data)
            bundle.write(signature, entry + ".asc")
            for algorithm in ("md5", "sha1", "sha256", "sha512"):
                digest = hashlib.new(algorithm, data).hexdigest()
                if Path(f"{path}.{algorithm}").read_text().strip() != digest:
                    raise ValueError(f"{path}: incorrect {algorithm}")
                bundle.writestr(f"{entry}.{algorithm}", digest)
    with args.output.open("xb") as target:
        target.write(output.getbuffer())
    print(f"{VERSION}: verified {len(paths)} signatures and checksums in {args.output}")


if __name__ == "__main__":
    main()
