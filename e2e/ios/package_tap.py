import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import tap
from startup import HERE, output


def verify(devices):
    with tempfile.TemporaryDirectory(prefix="muse-pack-") as folder:
        root = Path(folder)
        for package in ("protocol", "rpc", "mused", "cli"):
            subprocess.run(["pnpm", "pack", "--pack-destination", root],
                           cwd=HERE.parents[1] / "packages" / package, check=True)
        subprocess.run(["npm", "install", "--ignore-scripts", "--no-audit", "--no-fund",
                        *root.glob("*.tgz")], cwd=root, check=True)
        modules = root / "node_modules"
        cli = modules / ".bin/muse"
        helper = modules / "@mimichunterz/mobileuse-mused/dist/muse-indigo"
        for executable in (cli, helper, helper.with_name("muse-orientation")):
            assert executable.is_file() and os.access(executable, os.X_OK), executable
        metadata = output("xcrun", "vtool", "-show-build", helper)
        print(metadata)
        assert re.search(r"^\s*minos 15\.6$", metadata, re.MULTILINE), metadata
        tap.main(devices, (cli,), helper)


if __name__ == "__main__":
    verify(sys.argv[1:])
