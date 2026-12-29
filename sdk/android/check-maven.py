"""Use an isolated Maven repository. Set ANDROID_SERIAL for disposable emulator tests."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

os.chdir(Path(__file__).resolve().parent)
version = Path("../../VERSION").read_text().strip()
gradle = ["./gradlew", *sys.argv[1:]]
subprocess.run([sys.executable, "-B", "central/test_bundle.py"], check=True)
with TemporaryDirectory() as temp:
    repo = Path(temp) / "repo"
    subprocess.run([*gradle, f"-PcentralStaging={repo}", "stageCentral",
                    ":mobileuse-sdk:testDebugUnitTest", ":mobileuse-transport:testDebugUnitTest",
                    ":mobileuse-flutter:testDebugUnitTest"], check=True)
    home = Path(temp) / "gpg"
    home.mkdir(mode=0o700)
    env = dict(os.environ, GNUPGHOME=str(home))
    subprocess.run(["gpg", "--batch", "--passphrase", "", "--quick-generate-key",
                    "Local test <test@example.invalid>", "rsa2048", "sign", "1d"], env=env, check=True)
    subprocess.run([sys.executable, "-B", "central/bundle.py", repo, Path(temp) / "test.zip",
                    "--key", "test@example.invalid"], env=env, check=True)
    # The default host also exercises POM-only clients. Other combinations
    # consume Gradle metadata. Each comparison uses the same variant twice.
    for kotlin in ("2.0.0", "2.0.21", "2.1.20", "2.2.21"):
        baseline = Path(temp) / kotlin
        baseline.mkdir()
        host = [*gradle, "-p", "maven-test", f"-Prepository={repo}", f"-PsdkVersion={version}",
                f"-PhostKotlin={kotlin}", f"-Pbaseline={baseline}"]
        if kotlin != "2.1.20":
            host.append("-PmoduleMetadata")
        print(f"Checking Kotlin {kotlin}", flush=True)
        subprocess.run([*host, "-PwithoutSdk", "checkGraphs", ":kotlin:assembleDebug"], check=True)
        subprocess.run([*host, "checkGraphs", "assembleDebug", "assembleRelease", ":view:assembleMisuse",
                        ":kotlin:dependencyInsight", "--configuration", "debugRuntimeClasspath",
                        "--dependency", "kotlin-stdlib"], check=True)
        subprocess.run([sys.executable, "maven-test/check.py", version], check=True)
