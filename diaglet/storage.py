"""Strict UTF-8 JSON and atomic local writes for Diaglet documents."""

import json
import os
from pathlib import Path
import tempfile
from typing import Any

from .core import Diagram
from .errors import DiagramError

MAX_DOCUMENT_BYTES = 16 * 1024 * 1024


def _object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in pairs:
        if key in result:
            raise DiagramError("duplicate_key", "", f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def _invalid_constant(token: str) -> None:
    raise DiagramError("invalid_number", "", f"Unsupported numeric constant: {token}")


def loads(content: str) -> Diagram:
    """Parse a UTF-8-compatible JSON string and validate all records."""
    try:
        if len(content.encode("utf-8")) > MAX_DOCUMENT_BYTES:
            raise DiagramError("file_too_large", "", "Diagram exceeds the 16 MiB file limit")
        data = json.loads(content, object_pairs_hook=_object, parse_constant=_invalid_constant)
    except DiagramError:
        raise
    except (ValueError, RecursionError) as error:
        raise DiagramError("invalid_json", "", str(error)) from error
    if type(data) is not dict:
        raise DiagramError("invalid_fields", "", "Expected a diagram object")
    return Diagram(data)


def dumps(diagram: Diagram) -> str:
    """Return stable, indented JSON with sorted keys and a final LF."""
    try:
        data = json.dumps(diagram.to_dict(), sort_keys=True, indent=2, ensure_ascii=False, allow_nan=False)
    except ValueError as error:
        raise DiagramError("serialization_failed", "", str(error)) from error
    result = data + "\n"
    if len(result.encode("utf-8")) > MAX_DOCUMENT_BYTES:
        raise DiagramError("file_too_large", "", "Diagram exceeds the 16 MiB file limit")
    return result


def load(path: str | os.PathLike[str]) -> Diagram:
    """Open a local document without evaluating content or resolving assets."""
    try:
        with open(path, "rb") as file:
            data = file.read(MAX_DOCUMENT_BYTES + 1)
    except OSError as error:
        raise DiagramError("read_failed", str(path), str(error)) from error
    if len(data) > MAX_DOCUMENT_BYTES:
        raise DiagramError("file_too_large", str(path), "Diagram exceeds the 16 MiB file limit")
    try:
        return loads(data.decode("utf-8"))
    except UnicodeError as error:
        raise DiagramError("invalid_encoding", str(path), "Expected UTF-8") from error


def write_atomic(path: str | os.PathLike[str], data: bytes) -> None:
    """Flush a temporary sibling and atomically replace the destination."""
    destination = Path(path)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as file:
            temporary = Path(file.name)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, destination)
        temporary = None
    except OSError as error:
        raise DiagramError("write_failed", str(path), str(error)) from error
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def save(diagram: Diagram, path: str | os.PathLike[str]) -> None:
    """Validate serialization before replacing the local file."""
    write_atomic(path, dumps(diagram).encode("utf-8"))
