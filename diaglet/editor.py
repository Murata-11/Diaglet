"""Single-request stdio adapter for an editor's unsaved text buffer."""

import base64
import json
from pathlib import Path
import re
import sys
from typing import Any
from xml.etree import ElementTree as ET

from .core import Diagram
from .diff import apply_changes, compare
from .errors import DiagramError
from .git_review import snapshot
from .render import render_svg
from .storage import MAX_DOCUMENT_BYTES, _read_document, dumps, loads, save
from .validation import number, object_fields
from .visual_diff import _render_review, review_rows

MAX_REQUEST_BYTES = 6 * MAX_DOCUMENT_BYTES + 4096


def _local_path(name: Any, field: str) -> str:
    if type(name) is not str or not Path(name).is_absolute() or "\0" in name:
        raise DiagramError("invalid_request", field, "Expected a local absolute file path")
    return name


def _review_request(request: dict[str, Any]) -> dict[str, Any]:
    operation = request["review"]
    from_git = "git_revision" in request
    required = {"review", "base", "base_revision", "git_revision" if from_git else "target"}
    if operation in ("apply", "visual"):
        required |= {"target_revision"}
    if operation == "apply":
        required |= {"selected"}
    elif operation == "visual":
        required |= {"filter"}
    elif operation != "compare":
        raise DiagramError("invalid_request", "/review", "Unsupported review operation")
    object_fields(request, required, {"filter"} if operation == "apply" else set(), "")
    base_path = _local_path(request["base"], "/base")
    if from_git:
        try:
            resolved = Path(base_path).resolve()
        except (OSError, RuntimeError) as error:
            raise DiagramError("invalid_git_path", "/base", "Could not resolve the local diagram path") from error
        if Path(base_path).drive.startswith("\\") or resolved.drive.startswith("\\"):
            raise DiagramError("invalid_git_path", "/base", "Git comparison requires a local filesystem path")
        base_path = str(resolved)
    destination, before, base_revision = _read_document(base_path)
    if base_revision.hex() != request["base_revision"]:
        raise DiagramError("stale_base", "/base", "The base file changed. Reload it before reviewing.")
    source = {}
    if from_git:
        committed = snapshot(destination, request["git_revision"], pinned=operation != "compare")
        after, target_revision = committed.content, committed.revision
        source["git_commit"] = committed.commit
    else:
        _, after, disk_revision = _read_document(_local_path(request["target"], "/target"))
        target_revision = disk_revision.hex()
    if operation != "compare" and target_revision != request["target_revision"]:
        raise DiagramError("stale_target", "/target", "The comparison file changed. Compare it again.")
    base = loads(before)
    try:
        target = loads(after)
    except DiagramError as error:
        if not from_git:
            raise
        raise DiagramError("invalid_git_diagram", "/git_revision", f"Invalid diagram in Git: {error}") from error
    diff = compare(base, target)
    filter_value = request.get("filter", "all")
    rows = review_rows(diff, filter_value)
    if operation in ("compare", "visual"):
        svg = _render_review(base, target, rows)
        visual = {"visual": base64.b64encode(svg).decode("ascii")}
        if operation == "visual":
            return visual
        return {**diff.to_dict(), **visual, **source, "target_revision": target_revision}

    selection = request["selected"]
    if type(selection) is not list or not selection or any(type(key) is not list for key in selection):
        raise DiagramError("invalid_selection", "/selected", "Select one or more changes")
    keys = [tuple(key) for key in selection]
    if filter_value != "all":
        visible = {(row["collection"], row["id"]) for row in rows}
        if any(len(key) != 2 or any(type(part) is not str for part in key) or key not in visible
               for key in keys):
            raise DiagramError("hidden_selection", "/selected", "Apply only changes visible under the current filter")
    return {"document": dumps(apply_changes(base, diff, keys))}


def _file_request(request: dict[str, Any]) -> dict[str, Any]:
    action = request["file"]
    if action == "new":
        object_fields(request, {"file"}, set(), "")
        return {"document": dumps(Diagram()), "revision": None}
    if action == "open":
        object_fields(request, {"file", "path"}, set(), "")
    elif action == "save":
        object_fields(request, {"file", "path", "document", "revision"}, set(), "")
    else:
        raise DiagramError("invalid_request", "/file", "Unsupported file operation")

    name = _local_path(request["path"], "/path")
    if action == "open":
        _, content, revision = _read_document(name)
        loads(content)
        return {"document": content, "revision": revision.hex()}

    document, expected = request["document"], request["revision"]
    if type(document) is not str:
        raise DiagramError("invalid_request", "/document", "Expected document text")
    if expected is not None and (type(expected) is not str or not re.fullmatch(r"[0-9a-f]{64}", expected)):
        raise DiagramError("invalid_request", "/revision", "Expected a file revision or null")
    diagram = loads(document)
    try:
        destination = Path(name).resolve()
    except (OSError, RuntimeError) as error:
        raise DiagramError("write_failed", name, str(error)) from error
    if expected is not None:
        diagram._file_revisions[destination] = bytes.fromhex(expected)
    save(diagram, destination)
    return {"revision": diagram._file_revisions[destination].hex()}


def handle_request(request: Any) -> dict[str, Any]:
    """Preview or apply an SDK operation to the supplied document snapshot."""
    if type(request) is dict:
        if "file" in request:
            return _file_request(request)
        if "review" in request:
            return _review_request(request)
    object_fields(request, {"document"}, {"edit"}, "")
    document = request["document"]
    if type(document) is not str:
        raise DiagramError("invalid_request", "/document", "Expected document text")

    diagram = loads(document)
    if "edit" not in request:
        svg = render_svg(diagram)
        shapes = diagram.to_dict()["shapes"]
        return {
            "image": base64.b64encode(svg).decode("ascii"),
            "shape_ids": sorted(shapes),
            "view_box": ET.fromstring(svg).attrib["viewBox"],
            "shape_geometry": [
                {"id": shape_id, "kind": shapes[shape_id]["kind"],
                 "geometry": shapes[shape_id]["geometry"]}
                for shape_id in sorted(shapes)
            ],
        }

    edit = request["edit"]
    if type(edit) is not dict or type(edit.get("operation")) is not str:
        raise DiagramError("invalid_request", "/edit", "Expected an edit operation")
    operation = edit["operation"]
    fields = {"operation", "id"}
    if operation == "add":
        object_fields(edit, fields | {"x", "y"}, {"kind", "label"}, "/edit")
        diagram.add_shape(edit["id"], x=edit["x"], y=edit["y"], width=100, height=52,
                          kind=edit.get("kind", "rectangle"), label=edit.get("label", ""))
    elif operation == "move":
        object_fields(edit, fields | {"x", "y"}, set(), "/edit")
        if edit["x"] is None or edit["y"] is None:
            raise DiagramError("invalid_number", "/edit", "Move requires both coordinates")
        diagram.update_geometry(edit["id"], x=edit["x"], y=edit["y"])
    elif operation == "move_many":
        object_fields(edit, {"operation", "ids", "dx", "dy"}, set(), "/edit")
        ids = edit["ids"]
        shapes = diagram.to_dict()["shapes"]
        if (type(ids) is not list or not ids or any(type(shape_id) is not str for shape_id in ids)
                or len(ids) != len(set(ids)) or any(shape_id not in shapes for shape_id in ids)):
            raise DiagramError("invalid_selection", "/edit/ids", "Select existing, distinct shape IDs")
        number(edit["dx"], "/edit/dx")
        number(edit["dy"], "/edit/dy")
        if edit["dx"] == 0 and edit["dy"] == 0:
            return {"document": document}
        with diagram.transaction() as draft:
            for shape_id in ids:
                geometry = shapes[shape_id]["geometry"]
                draft.update_geometry(shape_id, x=geometry["x"] + edit["dx"],
                                      y=geometry["y"] + edit["dy"])
    elif operation == "delete":
        object_fields(edit, fields, set(), "/edit")
        diagram.delete_shape(edit["id"])
    else:
        raise DiagramError("invalid_request", "/edit/operation", "Unsupported edit operation")
    return {"document": dumps(diagram)}


def main() -> int:
    """Read one JSON request from stdin and write one response to stdout."""
    try:
        content = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
        if len(content) > MAX_REQUEST_BYTES:
            raise DiagramError("request_too_large", "", "Editor request exceeds the supported size")
        try:
            request = json.loads(content.decode("utf-8"))
        except (ValueError, RecursionError) as error:
            raise DiagramError("invalid_json", "", str(error)) from error
        response = handle_request(request)
    except DiagramError as error:
        response = {"error": error.as_dict()}
    sys.stdout.buffer.write(json.dumps(response, ensure_ascii=True, allow_nan=False).encode("ascii"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
