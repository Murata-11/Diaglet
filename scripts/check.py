"""Run the same Python tests and local wheel smoke check as CI."""

import os
from pathlib import Path
import platform
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def check(*args: str | Path, cwd: Path = ROOT) -> None:
    subprocess.run(args, cwd=cwd, check=True)


def main() -> None:
    print(f"{platform.platform()} / Python {platform.python_version()}", flush=True)
    check(sys.executable, "-m", "unittest", "discover", "-s", "tests", "-v")

    with TemporaryDirectory(prefix="diaglet-check-") as directory:
        temporary = Path(directory)
        check(sys.executable, "-m", "pip", "--disable-pip-version-check", "wheel",
              "--no-cache-dir", "--no-deps", "--no-build-isolation", "--no-index",
              "--wheel-dir", temporary, ROOT, cwd=temporary)
        wheel, = temporary.glob("diaglet-*.whl")

        environment = temporary / "venv"
        check(sys.executable, "-m", "venv", environment, cwd=temporary)
        binary_dir = environment / ("Scripts" if os.name == "nt" else "bin")
        python = binary_dir / ("python.exe" if os.name == "nt" else "python")
        cli = binary_dir / ("diaglet.exe" if os.name == "nt" else "diaglet")
        check(python, "-I", "-m", "pip", "--disable-pip-version-check", "install",
              "--no-cache-dir", "--no-index", "--no-deps", wheel, cwd=temporary)

        check(python, "-I", "-c", """
from diaglet import Diagram, load, save
from diaglet.diff import apply_changes, compare

initial = Diagram()
save(initial, "smoke.diaglet")
target = Diagram()
target.add_shape("test", x=0, y=0, width=10, height=10)
result = apply_changes(initial, compare(initial, target), [("shapes", "test")])
save(result, "smoke.diaglet")
assert load("smoke.diaglet").to_dict() == target.to_dict()
""", cwd=temporary)
        check(cli, "validate", "smoke.diaglet", cwd=temporary)
        check(cli, "render", "smoke.diaglet", "smoke.svg", cwd=temporary)
        if "<svg " not in (temporary / "smoke.svg").read_text(encoding="utf-8"):
            raise RuntimeError("Installed CLI did not produce SVG")
        print("Installed wheel: SDK and CLI smoke checks passed", flush=True)


if __name__ == "__main__":
    main()
