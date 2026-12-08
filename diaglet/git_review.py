"""Read the same diagram path from a local, immutable Git commit."""

from dataclasses import dataclass
from hashlib import sha256
import os
from pathlib import Path
import re
import subprocess

from .errors import DiagramError
from .storage import MAX_DOCUMENT_BYTES

_COMMIT = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
_REVISION = re.compile(r"[0-9a-fA-F]{7,64}")


@dataclass(frozen=True)
class GitSnapshot:
    commit: str
    content: str
    revision: str


def _git_executable() -> str:
    executable = "git.exe" if os.name == "nt" else "git"
    for entry in os.get_exec_path():
        directory = Path(entry)
        if directory.is_absolute() and not directory.drive.startswith("\\\\"):
            candidate = directory / executable
            if candidate.is_file() and os.access(candidate, os.X_OK):
                return str(candidate)
    raise DiagramError("git_unavailable", "/git_revision", "Git was not found on PATH")


def _git(executable: str, cwd: Path, *args: str, error_code: str, message: str) -> bytes:
    # Limit configuration to the repository itself and disable implicit transport.
    environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    environment.update({
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_NO_LAZY_FETCH": "1",
        "GIT_ALLOW_PROTOCOL": "",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_NO_REPLACE_OBJECTS": "1",
        "GIT_LITERAL_PATHSPECS": "1",
    })
    try:
        return subprocess.run(
            [executable, "--no-pager", "--no-lazy-fetch", *args], cwd=cwd, env=environment,
            stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=10,
        ).stdout
    except subprocess.CalledProcessError as error:
        raise DiagramError(error_code, "/git_revision", message) from error
    except subprocess.TimeoutExpired as error:
        raise DiagramError("git_timeout", "/git_revision", "The local Git read timed out") from error
    except OSError as error:
        raise DiagramError("git_unavailable", "/git_revision", "Could not start local Git") from error


def snapshot(file_path: Path, revision: str, *, pinned: bool = False) -> GitSnapshot:
    """Read a validated commit's blob at the local file's repository-relative path."""
    pattern = _COMMIT if pinned else _REVISION
    if not isinstance(revision, str) or not (pattern.fullmatch(revision) or (not pinned and revision == "HEAD")):
        raise DiagramError("invalid_git_revision", "/git_revision", "Use HEAD or a hexadecimal commit ID")
    if file_path.drive.startswith("\\\\"):
        raise DiagramError("invalid_git_path", "/base", "Git comparison requires a local filesystem path")
    git = _git_executable()
    _git(git, file_path.parent, "--version", error_code="git_unsupported",
         message="Git must support --no-lazy-fetch for offline review")
    root_bytes = _git(git, file_path.parent, "rev-parse", "--show-toplevel",
                      error_code="git_worktree_required", message="Open a diagram in a local Git working tree")
    root = Path(os.fsdecode(root_bytes.removesuffix(b"\n"))).resolve()
    try:
        relative = file_path.relative_to(root).as_posix()
    except ValueError as error:
        raise DiagramError("invalid_git_path", "/base", "The diagram path is outside the Git working tree") from error
    commit_bytes = _git(git, root, "rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}",
                        error_code="git_commit_missing", message="The Git commit is not available locally")
    commit = commit_bytes.decode("ascii").strip()
    if not _COMMIT.fullmatch(commit):
        raise DiagramError("git_read_failed", "/git_revision", "Git did not return a commit ID")
    entry = _git(git, root, "ls-tree", "--full-tree", "-z", commit, "--", relative,
                 error_code="git_read_failed", message="Could not read the local Git tree")
    if not entry:
        raise DiagramError("git_path_missing", "/git_revision", "The commit has no diagram at this path")
    metadata, separator, name = entry.partition(b"\t")
    fields = metadata.split()
    if (not separator or name != os.fsencode(relative) + b"\0" or len(fields) != 3
            or fields[0] not in (b"100644", b"100755") or fields[1] != b"blob"
            or not _COMMIT.fullmatch(fields[2].decode("ascii"))):
        raise DiagramError("git_not_file", "/git_revision", "The Git path is not a regular file")

    blob = fields[2].decode("ascii")
    missing = {"error_code": "git_blob_missing", "message": "The diagram blob is not available locally"}
    size = int(_git(git, root, "cat-file", "-s", blob, **missing))
    if size > MAX_DOCUMENT_BYTES:
        raise DiagramError("file_too_large", "/git_revision", "The Git diagram exceeds the 16 MiB limit")
    data = _git(git, root, "cat-file", "blob", blob, **missing)
    if len(data) != size:
        raise DiagramError("git_read_failed", "/git_revision", "The Git blob length changed during the read")
    try:
        return GitSnapshot(commit, data.decode("utf-8"), sha256(data).hexdigest())
    except UnicodeError as error:
        raise DiagramError("invalid_encoding", "/git_revision", "The Git diagram must be UTF-8") from error
