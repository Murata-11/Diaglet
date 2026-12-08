"""Version 1 format validation, including cross-record invariants."""

import math
import re
from typing import Any

from .errors import DiagramError

VERSION = 1
MAX_COORDINATE = 1_000_000
MAX_DEPTH = 64
ID = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
COLOR = re.compile(r"#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})")
KINDS = {"rectangle", "ellipse"}


def object_fields(value: Any, required: set[str], optional: set[str], path: str) -> None:
    if type(value) is not dict or not required <= value.keys() or value.keys() - required - optional:
        raise DiagramError("invalid_fields", path, "Missing or unexpected object fields")


def text(value: Any, path: str) -> None:
    if type(value) is not str or any(
        not (char in "\t\n\r" or "\x20" <= char <= "\ud7ff"
             or "\ue000" <= char <= "\ufffd" or "\U00010000" <= char <= "\U0010ffff")
        for char in value
    ):
        raise DiagramError("invalid_text", path, "Expected text with valid Unicode characters")


def number(value: Any, path: str, minimum: float = -MAX_COORDINATE,
           maximum: float = MAX_COORDINATE) -> None:
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise DiagramError("invalid_number", path, f"Expected a finite number between {minimum} and {maximum}")


def identifier(value: Any, path: str) -> None:
    if type(value) is not str or not ID.fullmatch(value):
        raise DiagramError("invalid_id", path, "Expected a 1–128 character ASCII identifier")


def json_value(value: Any, path: str, depth: int = 0) -> None:
    if depth > MAX_DEPTH:
        raise DiagramError("metadata_depth", path, "Metadata nesting exceeds the supported depth")
    if type(value) is dict:
        for key, item in value.items():
            text(key, path)
            json_value(item, f"{path}/{key}", depth + 1)
    elif type(value) is list:
        for index, item in enumerate(value):
            json_value(item, f"{path}/{index}", depth + 1)
    elif type(value) is str:
        text(value, path)
    elif type(value) is float and not math.isfinite(value):
        raise DiagramError("invalid_number", path, "Metadata numbers must be finite")
    elif type(value) not in (type(None), bool, int, float):
        raise DiagramError("invalid_metadata", path, "Expected a JSON value")


def style(value: Any, path: str) -> None:
    object_fields(value, set(), {"fill", "stroke", "stroke_width", "opacity", "font_size"}, path)
    for key, item in value.items():
        field = f"{path}/{key}"
        if key in {"fill", "stroke"}:
            if type(item) is not str or not COLOR.fullmatch(item):
                raise DiagramError("invalid_color", field, "Expected #RRGGBB or #RRGGBBAA")
        elif key == "opacity":
            number(item, field, 0, 1)
        else:
            number(item, field, 0, 256)


def validate(data: Any) -> None:
    """Raise DiagramError if a decoded object violates the version 1 format."""
    object_fields(data, {"version", "shapes", "connections"}, set(), "")
    if type(data["version"]) is not int or data["version"] != VERSION:
        raise DiagramError("unsupported_version", "/version", "Only diagram format version 1 is supported")

    shapes, connections = data["shapes"], data["connections"]
    for name, records in (("shapes", shapes), ("connections", connections)):
        if type(records) is not dict:
            raise DiagramError("invalid_fields", f"/{name}", "Expected an object keyed by ID")
        for record_id in records:
            identifier(record_id, f"/{name}")

    for shape_id, shape in shapes.items():
        path = f"/shapes/{shape_id}"
        object_fields(shape, {"kind", "geometry"}, {"label", "metadata", "style"}, path)
        if type(shape["kind"]) is not str or shape["kind"] not in KINDS:
            raise DiagramError("unknown_kind", f"{path}/kind", "Unsupported shape kind")
        geometry = shape["geometry"]
        object_fields(geometry, {"x", "y", "width", "height"}, set(), f"{path}/geometry")
        for key, value in geometry.items():
            number(value, f"{path}/geometry/{key}")
            if key in {"width", "height"} and value < 0.001:
                raise DiagramError("invalid_size", f"{path}/geometry/{key}", "Size must be at least 0.001 document units")
        if "label" in shape:
            text(shape["label"], f"{path}/label")
        if "style" in shape:
            style(shape["style"], f"{path}/style")
        if "metadata" in shape:
            json_value(shape["metadata"], f"{path}/metadata")

    for connection_id, connection in connections.items():
        path = f"/connections/{connection_id}"
        if connection_id in shapes:
            raise DiagramError("duplicate_id", path, "ID already belongs to a shape")
        object_fields(connection, {"source", "target"}, {"waypoints"}, path)
        for key in ("source", "target"):
            field = f"{path}/{key}"
            identifier(connection[key], field)
            if connection[key] not in shapes:
                raise DiagramError("missing_reference", field, "Endpoint must name an existing shape")
        if "waypoints" in connection:
            if type(connection["waypoints"]) is not list:
                raise DiagramError("invalid_point", f"{path}/waypoints", "Expected an array of points")
            for index, point in enumerate(connection["waypoints"]):
                field = f"{path}/waypoints/{index}"
                if type(point) is not list or len(point) != 2:
                    raise DiagramError("invalid_point", field, "Expected an [x, y] array")
                number(point[0], f"{field}/0")
                number(point[1], f"{field}/1")
