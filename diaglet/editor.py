"""Single-request stdio adapter for an editor's unsaved text buffer."""

import base64
import json
from pathlib import Path
import re
import sys
from typing import Any

from .core import Diagram
from .errors import DiagramError
from .render import render_svg
from .storage import MAX_DOCUMENT_BYTES, _read_document, dumps, loads, save
from .validation import object_fields

MAX_REQUEST_BYTES = 6 * MAX_DOCUMENT_BYTES + 4096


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

    name = request["path"]
    if type(name) is not str or not Path(name).is_absolute() or "\0" in name:
        raise DiagramError("invalid_request", "/path", "Expected a local absolute file path")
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
    if type(request) is dict and "file" in request:
        return _file_request(request)
    object_fields(request, {"document"}, {"edit"}, "")
    document = request["document"]
    if type(document) is not str:
        raise DiagramError("invalid_request", "/document", "Expected document text")

    diagram = loads(document)
    if "edit" not in request:
        svg = render_svg(diagram)
        return {
            "image": base64.b64encode(svg).decode("ascii"),
            "shape_ids": sorted(diagram.to_dict()["shapes"]),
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
