"""Use an isolated Maven repository. Set ANDROID_SERIAL for disposable emulator tests."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

os.chdir(Path(__file__).resolve().parent)
version = Path("../../VERSION").read_text().strip()
gradle = ["./gradlew", *sys.argv[1:]]
with TemporaryDirectory() as temp:
    repo = Path(temp) / "repo"
    subprocess.run([*gradle, f"-PcentralStaging={repo}", "stageCentral",
                    ":mobileuse-sdk:testDebugUnitTest", ":mobileuse-transport:testDebugUnitTest"], check=True)
    home = Path(temp) / "gpg"
    home.mkdir(mode=0o700)
    env = dict(os.environ, GNUPGHOME=str(home))
    subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key",
                    "Local test <test@example.invalid>", "rsa2048", "sign", "1d"], env=env, check=True)
    subprocess.run([sys.executable, "central/bundle.py", repo, Path(temp) / "test.zip",
                    "--key", "test@example.invalid"], env=env, check=True)
    subprocess.run([*gradle, "-p", "maven-test", f"-Prepository={repo}", f"-PsdkVersion={version}",
                    "checkGraphs", "assembleDebug", "assembleRelease", ":view:assembleMisuse"], check=True)
    subprocess.run([sys.executable, "maven-test/check.py", version], check=True)
