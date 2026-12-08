"""Headless diagram operations shared by SDK, CLI, and editor adapters."""

from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
from typing import Any, Iterator

from .errors import DiagramError
from .validation import VERSION, identifier, validate


class Diagram:
    """A validated version 1 diagram with explicit, caller-supplied IDs."""

    def __init__(self, data: dict[str, Any] | None = None) -> None:
        if data is None:
            data = {"version": VERSION, "shapes": {}, "connections": {}}
        validate(data)
        self._data = deepcopy(data)
        self._transaction_active = False
        self._file_revisions: dict[Path, bytes] = {}

    def to_dict(self) -> dict[str, Any]:
        """Return a detached snapshot with all document fields."""
        return deepcopy(self._data)

    @contextmanager
    def transaction(self) -> Iterator["Diagram"]:
        """Commit the isolated draft on success. Exceptions discard its changes."""
        if self._transaction_active:
            raise DiagramError("transaction_active", "", "Use the draft within the transaction")
        draft = Diagram(self._data)
        self._transaction_active = True
        try:
            yield draft
            self._data = draft.to_dict()
        finally:
            self._transaction_active = False

    def _replace(self, collection: str, item_id: str, record: dict | None) -> None:
        if self._transaction_active:
            raise DiagramError("transaction_active", "", "Use the draft within the transaction")
        candidate = {**self._data, collection: self._data[collection].copy()}
        if record is None:
            del candidate[collection][item_id]
        else:
            candidate[collection][item_id] = record
        validate(candidate)
        if record is not None:
            candidate[collection][item_id] = deepcopy(record)
        self._data = candidate

    def _new_id(self, item_id: str) -> None:
        identifier(item_id, "")
        if item_id in self._data["shapes"] or item_id in self._data["connections"]:
            raise DiagramError("duplicate_id", "", f"ID is already in use: {item_id}")

    def _record(self, collection: str, item_id: str) -> dict:
        identifier(item_id, f"/{collection}")
        try:
            return self._data[collection][item_id]
        except KeyError:
            raise DiagramError("not_found", f"/{collection}/{item_id}", "Object does not exist") from None

    def add_shape(self, shape_id: str, *, kind: str = "rectangle", x: float, y: float,
                  width: float, height: float, label: str = "",
                  metadata: Any = None, style: dict[str, Any] | None = None) -> None:
        """Add a rectangle or ellipse, with coordinates in document units."""
        self._new_id(shape_id)
        record = {
            "kind": kind, "geometry": {"x": x, "y": y, "width": width, "height": height},
            "label": label,
        }
        if metadata is not None:
            record["metadata"] = metadata
        if style is not None:
            record["style"] = style
        self._replace("shapes", shape_id, record)

    def duplicate_shape(self, shape_id: str, new_id: str) -> None:
        """Duplicate all shape fields under a new ID, preserving position."""
        self._new_id(new_id)
        self._replace("shapes", new_id, self._record("shapes", shape_id))

    def update_geometry(self, shape_id: str, *, x: float | None = None, y: float | None = None,
                        width: float | None = None, height: float | None = None) -> None:
        """Move and/or resize one shape using absolute coordinates."""
        shape = self._record("shapes", shape_id)
        updates = {"x": x, "y": y, "width": width, "height": height}
        geometry = {**shape["geometry"], **{key: value for key, value in updates.items() if value is not None}}
        self._replace("shapes", shape_id, {**shape, "geometry": geometry})

    def set_label(self, shape_id: str, label: str) -> None:
        """Change the shape label."""
        self._replace("shapes", shape_id, {**self._record("shapes", shape_id), "label": label})

    def delete_shape(self, shape_id: str) -> None:
        """Delete a shape after its connections have been explicitly removed."""
        self._record("shapes", shape_id)
        self._replace("shapes", shape_id, None)

    def connect(self, connection_id: str, source: str, target: str, *,
                waypoints: list[list[float]] | None = None) -> None:
        """Connect existing shapes using optional absolute intermediate points."""
        self._new_id(connection_id)
        record = {"source": source, "target": target}
        if waypoints is not None:
            record["waypoints"] = waypoints
        self._replace("connections", connection_id, record)

    def disconnect(self, connection_id: str) -> None:
        """Remove one connection."""
        self._record("connections", connection_id)
        self._replace("connections", connection_id, None)
