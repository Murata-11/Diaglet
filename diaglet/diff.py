"""Compare validated diagrams and apply an explicit selection of record changes."""

from dataclasses import dataclass
from hashlib import sha256
import json
from typing import Any, Iterable, Literal

from .core import Diagram
from .errors import DiagramError

Collection = Literal["shapes", "connections"]
ChangeKey = tuple[Collection, str]
_COLLECTIONS: tuple[Collection, ...] = ("shapes", "connections")


def _canonical_json(data: dict[str, Any]) -> str:
    return json.dumps(data, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _revision(data: dict[str, Any]) -> str:
    return sha256(_canonical_json(data).encode("utf-8")).hexdigest()


def _record_json(record: dict[str, Any] | None) -> str | None:
    return _canonical_json(record) if record is not None else None


@dataclass(frozen=True)
class _Change:
    collection: Collection
    item_id: str
    before: str | None
    after: str | None

    @property
    def key(self) -> ChangeKey:
        return self.collection, self.item_id

    def to_dict(self) -> dict[str, Any]:
        operation = "add" if self.before is None else "remove" if self.after is None else "modify"
        return {
            "collection": self.collection,
            "id": self.item_id,
            "operation": operation,
            "before": json.loads(self.before) if self.before is not None else None,
            "after": json.loads(self.after) if self.after is not None else None,
        }


@dataclass(frozen=True)
class DiagramDiff:
    """An in-memory structural diff produced by compare()."""

    base_revision: str
    _changes: tuple[_Change, ...]

    def to_dict(self) -> dict[str, Any]:
        """Return detached, JSON-compatible rows in collection and ID order."""
        return {
            "base_revision": self.base_revision,
            "changes": [change.to_dict() for change in self._changes],
        }


def compare(before: Diagram, after: Diagram) -> DiagramDiff:
    """Compare records by collection and ID, without mutating either diagram."""
    base = before.to_dict()
    target = after.to_dict()
    changes = []
    for collection in _COLLECTIONS:
        old, new = base[collection], target[collection]
        for item_id in sorted(old.keys() | new.keys()):
            previous, current = _record_json(old.get(item_id)), _record_json(new.get(item_id))
            if previous != current:
                changes.append(_Change(collection, item_id, previous, current))
    return DiagramDiff(_revision(base), tuple(changes))


def apply_changes(base: Diagram, diff: DiagramDiff, selected: Iterable[ChangeKey]) -> Diagram:
    """Return a new validated diagram containing exactly the selected changes.

    A changed base raises `stale_base`. Unknown keys raise `unknown_change`.
    Invalid resulting references raise the usual diagram validation errors.
    """
    candidate = base.to_dict()
    if _revision(candidate) != diff.base_revision:
        raise DiagramError("stale_base", "", "The diagram changed since this diff was generated")

    selection = set()
    for key in selected:
        if (not isinstance(key, tuple) or len(key) != 2
                or any(type(part) is not str for part in key)):
            raise DiagramError("invalid_selection", "", "Select changes using (collection, id) tuples")
        selection.add(key)
    unknown = selection - {change.key for change in diff._changes}
    if unknown:
        collection, item_id = min(unknown)
        raise DiagramError("unknown_change", f"/{collection}/{item_id}", "The selected change is not in the diff")

    for change in diff._changes:
        if change.key in selection:
            collection = candidate[change.collection]
            if change.after is None:
                del collection[change.item_id]
            else:
                collection[change.item_id] = json.loads(change.after)

    # Validation visits records in insertion order, so stabilize the first error too.
    for collection in _COLLECTIONS:
        candidate[collection] = dict(sorted(candidate[collection].items()))
    result = Diagram(candidate)
    # A future save should check the base's on-disk generation, never the target's.
    result._file_revisions = base._file_revisions.copy()
    return result
