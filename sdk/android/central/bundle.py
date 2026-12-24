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
from pathlib import Path
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED

import xml_locate

GROUP = "io.github.mimichunterz"
VERSION = (Path(__file__).resolve().parents[3] / "VERSION").read_text().strip()
DEPS = {
    "sdk": {"core": "compile", "transport": "runtime"},
    "core": {"protocol": "compile"},
    "transport": {"protocol": "runtime", "core": "runtime"},
    "compose": {"core": "compile"},
    "protocol": {},
}


def artifacts(repo):
    yield from sdk_artifacts(repo)
    yield from xml_locate.artifacts(repo, VERSION)


def sdk_artifacts(repo):
    for module, edges in DEPS.items():
        name = f"mobileuse-{module}"
        directory = repo / GROUP.replace(".", "/") / name / VERSION
        base = directory / f"{name}-{VERSION}"
        pom = ET.parse(f"{base}.pom").getroot()
        for element in pom.iter():
            element.tag = element.tag.split("}")[-1]
        kind = "jar" if module == "protocol" else "aar"
        for field, expected in [
            ("groupId", GROUP), ("artifactId", name), ("version", VERSION), ("packaging", kind)
        ]:
            if pom.findtext(field, "jar" if field == "packaging" else None) != expected:
                raise ValueError(f"{name}: invalid {field}")
        for field in ("name", "description", "url", "licenses/license/url", "developers/developer/name", "scm/url"):
            if not pom.findtext(field):
                raise ValueError(f"{name}: missing {field}")
        actual = {d.findtext("artifactId"): (d.findtext("scope"), d.findtext("version"))
                  for d in pom.findall("dependencies/dependency") if d.findtext("groupId") == GROUP}
        if actual != {f"mobileuse-{k}": (v, VERSION) for k, v in edges.items()}:
            raise ValueError(f"{name}: incorrect dependencies {actual}")
        for suffix in (f".{kind}", ".module", ".pom", "-sources.jar", "-javadoc.jar"):
            path = Path(f"{base}{suffix}")
            if suffix.endswith(("jar", "aar")):
                with ZipFile(path) as archive:
                    if not any(n.endswith((".kt", ".class", "classes.jar", "index.html")) for n in archive.namelist()):
                        raise ValueError(f"Empty {path}")
            yield path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--key", required=True, help="GPG signing key fingerprint")
    args = parser.parse_args()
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
