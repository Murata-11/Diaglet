"""Strict UTF-8 JSON and atomic local writes for Diaglet documents."""

from contextlib import contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import tempfile
from typing import Any, Iterator

from .core import Diagram
from .errors import DiagramError

MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
SAVE_CONFLICT_MESSAGE = ("The file differs from the last loaded or saved revision. "
                         "Load the latest file and reapply the intended edits.")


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


def _read_document(path: str | os.PathLike[str]) -> tuple[Path, str, bytes]:
    """Read content and its exact revision from the same file handle."""
    try:
        destination = Path(path).resolve()
        with destination.open("rb") as file:
            data = file.read(MAX_DOCUMENT_BYTES + 1)
    except (OSError, RuntimeError) as error:
        raise DiagramError("read_failed", str(path), str(error)) from error
    if len(data) > MAX_DOCUMENT_BYTES:
        raise DiagramError("file_too_large", str(path), "Diagram exceeds the 16 MiB file limit")
    try:
        content = data.decode("utf-8")
    except UnicodeError as error:
        raise DiagramError("invalid_encoding", str(path), "Expected UTF-8") from error
    return destination, content, sha256(data).digest()


def load(path: str | os.PathLike[str]) -> Diagram:
    """Open a local document without evaluating content or resolving assets."""
    destination, content, revision = _read_document(path)
    diagram = loads(content)
    diagram._file_revisions[destination] = revision
    return diagram


def write_atomic(path: str | os.PathLike[str], data: bytes, *, create_only: bool = False) -> None:
    """Flush a temporary sibling and atomically publish it to the destination."""
    destination = Path(path)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as file:
            temporary = Path(file.name)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        if create_only:
            # A writer outside the lock can create the file after the revision check.
            try:
                os.link(temporary, destination)
            except FileExistsError as error:
                raise DiagramError("save_conflict", str(path), SAVE_CONFLICT_MESSAGE) from error
        else:
            os.replace(temporary, destination)
            temporary = None
    except OSError as error:
        raise DiagramError("write_failed", str(path), str(error)) from error
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


@contextmanager
def _save_lock(destination: Path) -> Iterator[None]:
    # Lock a stable sibling, since os.replace swaps the diagram inode.
    # Keep the lock file so waiters and new writers always lock the same inode.
    name = os.fsencode(os.path.normcase(destination.name))
    lock = destination.with_name(f".diaglet-{sha256(name).hexdigest()}.lock")
    with lock.open("a+b") as file:
        if os.name == "nt":
            import msvcrt

            file.seek(0)
            # Windows permits a byte-range lock beyond the end of an empty file.
            msvcrt.locking(file.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(file.fileno(), fcntl.LOCK_EX)
        yield
        # Closing the descriptor releases the OS lock, including after errors.


def save(diagram: Diagram, path: str | os.PathLike[str]) -> None:
    """Create a file or replace the same byte revision observed by this diagram."""
    try:
        destination = Path(path).resolve()
        with _save_lock(destination):
            expected = diagram._file_revisions.get(destination)
            try:
                with destination.open("rb") as file:
                    current = sha256(file.read(MAX_DOCUMENT_BYTES + 1)).digest()
            except FileNotFoundError:
                current = None
            if current != expected:
                raise DiagramError("save_conflict", str(path), SAVE_CONFLICT_MESSAGE)
            content = dumps(diagram).encode("utf-8")
            write_atomic(destination, content, create_only=expected is None)
            diagram._file_revisions[destination] = sha256(content).digest()
    except (OSError, RuntimeError) as error:
        raise DiagramError("write_failed", str(path), str(error)) from error
