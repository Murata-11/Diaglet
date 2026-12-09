"""Offline consistency check for the resvg v0.51.0 Linux notice review.

Inputs are a v0.51.0 source checkout and the first-build log excerpt in
docs/review. This checks evidence consistency, not binary linkage or licenses.
"""

import argparse
import hashlib
import re
from pathlib import Path

try:
    import tomllib  # Python 3.11+; this is a development-only tool.
except ModuleNotFoundError:
    tomllib = None


COMPILED = re.compile(r"\bCompiling ([A-Za-z0-9_-]+) v(\d+\.\d+\.\d+)\b")
REQUIRED = {"resvg", "usvg", "svgtypes", "filtra", "gif", "image-webp",
            "zune-jpeg", "tiny-skia", "png"}
FEATURES = {"svgz", "text", "system-fonts", "memmap-fonts", "raster-images"}
LOCK_SHA256 = "4b52bff5fb97a05499a97bfb91b581b3c74fad5d807910ea34ac2a79b7807040"
LOG_SHA256 = "4e6393ff706a867bd9e84a8495f4ba5752efe2b42cc937214b8056ae285fec09"


def verify_official_inputs(
    source: Path, log: Path, *,
    expected_lock_sha: str = LOCK_SHA256,
    expected_log_sha: str = LOG_SHA256,
) -> None:
    """Check exact official inputs before interpreting the normalized excerpt."""
    for label, path, expected in (
        ("normalized first-build log", log, expected_log_sha),
        ("v0.51.0 Cargo.lock", source / "Cargo.lock", expected_lock_sha),
    ):
        data = path.read_bytes()
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ValueError(f"{label} is not UTF-8") from error
        actual = hashlib.sha256(data).hexdigest()
        if actual != expected:
            raise ValueError(
                f"{label} SHA-256 mismatch: expected {expected}, got {actual}; "
                "use exact UTF-8 bytes with LF line endings"
            )


def check(source: Path, log: Path) -> int:
    if tomllib is None:
        raise ValueError("notice review tool requires Python 3.11 or newer")
    workspace = tomllib.loads((source / "Cargo.toml").read_text(encoding="utf-8"))
    resvg = tomllib.loads((source / "crates/resvg/Cargo.toml").read_text(encoding="utf-8"))
    lock = tomllib.loads((source / "Cargo.lock").read_text(encoding="utf-8"))
    lines = log.read_text(encoding="utf-8").splitlines()

    if workspace["workspace"]["default-members"] != ["crates/resvg"]:
        raise ValueError("workspace default member is not only crates/resvg")
    if resvg["package"]["version"] != "0.51.0":
        raise ValueError("resvg version is not v0.51.0")
    if set(resvg["features"]["default"]) != FEATURES:
        raise ValueError("resvg default features changed")
    if set(resvg["features"]["raster-images"]) != {"gif", "image-webp", "dep:zune-jpeg"}:
        raise ValueError("raster-images dependencies changed")
    starts = [i for i, line in enumerate(lines)
              if "##[group]Run cargo build --release" in line]
    finishes = [i for i, line in enumerate(lines)
                if "Finished `release` profile" in line]
    if len(starts) != 1:
        raise ValueError("log must contain exactly one build")
    if len(finishes) != 1 or finishes[0] <= starts[0]:
        raise ValueError("first cargo build completion missing or misplaced")
    if any(COMPILED.search(line) for line in lines[:starts[0]] + lines[finishes[0] + 1:]):
        raise ValueError("compilation line outside first build")

    compiled = [match.groups() for line in lines[starts[0]:finishes[0] + 1]
                if (match := COMPILED.search(line))]
    if len(compiled) != len(set(compiled)) or not compiled:
        raise ValueError("empty or duplicate compilation list")
    by_name = {}
    for package in lock["package"]:
        by_name.setdefault(package["name"], set()).add(package["version"])
    for name, version in compiled:
        if version not in by_name.get(name, set()):
            raise ValueError(f"{name} {version} is absent from Cargo.lock")
    missing = REQUIRED - {name for name, _ in compiled}
    if missing:
        raise ValueError(f"expected first-build crates absent: {sorted(missing)}")
    print(f"OK: {len(compiled)} unique first-build crates match Cargo.lock; "
          "resvg v0.51.0 defaults include raster-images")
    return len(compiled)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="resvg v0.51.0 source checkout")
    parser.add_argument("log", type=Path, help="first-build log excerpt")
    args = parser.parse_args()
    try:
        verify_official_inputs(args.source, args.log)
        check(args.source, args.log)
    except (OSError, KeyError, UnicodeError, ValueError) as error:
        parser.exit(1, f"FAIL: {error}\n")


if __name__ == "__main__":
    main()
