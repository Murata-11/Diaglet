"""Build an unpublished VSIX with Microsoft's vsce packager."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
VSCE_PACKAGE = "@vscode/vsce@3.6.0"
LOCAL_PUBLISHER = "diaglet-local"
RUNTIME_FILES = ("bridge.js", "document.js", "extension.js", "review.js")
GENERATED_ENTRIES = {
    "extension.vsixmanifest", "[content_types].xml", "extension/package.json", "extension/readme.md",
}
ZIP_EPOCH = (1980, 1, 1, 0, 0, 0)


def package(output: Path) -> None:
    npm = shutil.which("npm")
    if npm is None:
        raise SystemExit("Install Node.js and npm to build the VSIX.")
    with TemporaryDirectory(prefix="diaglet-vsix-") as directory:
        temporary = Path(directory)
        stage = temporary / "extension"
        stage.mkdir()
        source = ROOT / "vscode"
        manifest = json.loads((source / "package.json").read_text(encoding="utf-8"))
        manifest["publisher"] = LOCAL_PUBLISHER
        manifest["files"] = [*RUNTIME_FILES, "media", "README.md", "LICENSE.txt"]
        (stage / "package.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        for name in RUNTIME_FILES + ("README.md",):
            shutil.copy2(source / name, stage / name)
        shutil.copy2(ROOT / "LICENSE", stage / "LICENSE.txt")
        shutil.copytree(source / "media", stage / "media")

        artifact = temporary / "diaglet-local.vsix"
        subprocess.run([
            npm, "exec", "--yes", "--ignore-scripts", "--no-audit", "--no-fund",
            "--cache", str(temporary / "npm-cache"), "--package", VSCE_PACKAGE, "--",
            "vsce", "package", "--no-dependencies", "--allow-missing-repository",
            "--out", str(artifact),
        ], cwd=stage, check=True)

        with ZipFile(artifact) as archive:
            actual = {name.lower() for name in archive.namelist() if not name.endswith("/")}
            required = {"extension.vsixmanifest", "[content_types].xml"} | {
                f"extension/{file.relative_to(stage).as_posix().lower()}"
                for file in stage.rglob("*") if file.is_file()
            }
            if actual != required or archive.testzip() is not None:
                raise RuntimeError(f"Unexpected VSIX content: {sorted(actual ^ required)}")
            normalized = temporary / "normalized.vsix"
            with ZipFile(normalized, "w") as result:
                result.comment = archive.comment
                for entry in archive.infolist():
                    data = archive.read(entry)
                    if entry.filename.lower() in GENERATED_ENTRIES:
                        entry.date_time = ZIP_EPOCH
                    result.writestr(entry, data)
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(normalized, output)
        print(f"Verified {LOCAL_PUBLISHER}.{manifest['name']} {manifest['version']} at {output}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="destination ending in .vsix")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".vsix":
        parser.error("the output must end in .vsix")
    package(args.output.resolve())


if __name__ == "__main__":
    main()
