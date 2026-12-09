"""Build an unpublished VSIX with Microsoft's vsce packager."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
TOOL_FILES = ROOT / "scripts" / "vsix-package"
LOCAL_PUBLISHER = "diaglet-local"
ZIP_EPOCH = (1980, 1, 1, 0, 0, 0)


def package(output: Path) -> None:
    if output.exists() or output.is_symlink():
        raise SystemExit(f"VSIX output already exists: {output}")
    npm = shutil.which("npm")
    if npm is None:
        raise SystemExit("Install Node.js and npm to build the VSIX.")
    with TemporaryDirectory(prefix="diaglet-vsix-") as directory:
        temporary = Path(directory)
        stage = temporary / "extension"
        stage.mkdir()
        tools = temporary / "tools"
        tools.mkdir()
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(TOOL_FILES / name, tools / name)
        subprocess.run([
            npm, "ci", "--engine-strict", "--ignore-scripts", "--no-audit", "--no-fund",
            "--cache", str(temporary / "npm-cache"),
        ], cwd=tools, check=True)
        source = ROOT / "vscode"
        manifest = json.loads((source / "package.json").read_text(encoding="utf-8"))
        manifest["publisher"] = LOCAL_PUBLISHER
        (stage / "package.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        for name in manifest["files"]:
            origin = ROOT / "LICENSE" if name == "LICENSE.txt" else source / name
            destination = stage / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(origin, destination)

        artifact = temporary / "diaglet-local.vsix"
        subprocess.run([
            str(tools / "node_modules" / ".bin" / "vsce"), "package",
            "--no-dependencies", "--allow-missing-repository",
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
                    entry.date_time = ZIP_EPOCH
                    result.writestr(entry, data)
            with ZipFile(normalized) as result:
                if result.namelist() != archive.namelist() or result.testzip() is not None:
                    raise RuntimeError("Normalized VSIX content changed")
        output.parent.mkdir(parents=True, exist_ok=True)
        try:
            with output.open("xb") as destination, normalized.open("rb") as source:
                try:
                    shutil.copyfileobj(source, destination)
                except BaseException:
                    destination.close()
                    output.unlink()
                    raise
        except FileExistsError as error:
            raise SystemExit(f"VSIX output already exists: {output}") from error
        print(f"Verified {LOCAL_PUBLISHER}.{manifest['name']} {manifest['version']} at {output}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="destination ending in .vsix")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".vsix":
        parser.error("the output must end in .vsix")
    package(args.output.absolute())


if __name__ == "__main__":
    main()
