"""Geometry shared by rendering and machine-readable observation."""

import math
from typing import Any

from .core import Diagram
from .errors import DiagramError
from .validation import KINDS, identifier, text

Point = tuple[float, float]
Bounds = tuple[float, float, float, float]


def search_shapes(diagram: Diagram, *, id: str | None = None, kind: str | None = None,
                  label: str | None = None) -> list[str]:
    """Return matching shape IDs in stable order; filters are exact and combined with AND."""
    if id is not None:
        identifier(id, "/search/shapes/id")
    if kind is not None and (type(kind) is not str or kind not in KINDS):
        raise DiagramError("unknown_kind", "/search/shapes/kind", "Unsupported shape kind")
    if label is not None:
        text(label, "/search/shapes/label")
    shapes = diagram.to_dict()["shapes"]
    return [shape_id for shape_id in sorted(shapes)
            if (id is None or shape_id == id)
            and (kind is None or shapes[shape_id]["kind"] == kind)
            and (label is None or shapes[shape_id].get("label") == label)]


def search_connections(diagram: Diagram, *, id: str | None = None,
                       source: str | None = None, target: str | None = None) -> list[str]:
    """Return matching connection IDs in stable order; filters are exact and combined with AND."""
    for field, value in (("id", id), ("source", source), ("target", target)):
        if value is not None:
            identifier(value, f"/search/connections/{field}")
    connections = diagram.to_dict()["connections"]
    return [connection_id for connection_id in sorted(connections)
            if (id is None or connection_id == id)
            and (source is None or connections[connection_id]["source"] == source)
            and (target is None or connections[connection_id]["target"] == target)]


def shape_bounds(shape: dict[str, Any]) -> Bounds:
    geometry = shape["geometry"]
    return geometry["x"], geometry["y"], geometry["width"], geometry["height"]


def _center(shape: dict[str, Any]) -> Point:
    x, y, width, height = shape_bounds(shape)
    return x + width / 2, y + height / 2


def _anchor(shape: dict[str, Any], toward: Point) -> Point:
    _, _, width, height = shape_bounds(shape)
    cx, cy = _center(shape)
    dx, dy = toward[0] - cx, toward[1] - cy
    if dx == dy == 0:
        return cx, cy
    # Use the unit direction to avoid underflow on very short segments.
    scale = max(abs(dx), abs(dy))
    ux, uy = dx / scale, dy / scale
    nx, ny = ux / (width / 2), uy / (height / 2)
    divisor = math.hypot(nx, ny) if shape["kind"] == "ellipse" else max(abs(nx), abs(ny))
    distance = 1 / divisor
    return cx + ux * distance, cy + uy * distance


def route(connection: dict[str, Any], shapes: dict[str, Any]) -> list[Point]:
    """Return the drawn polyline with endpoints projected to shape outlines."""
    source, target = shapes[connection["source"]], shapes[connection["target"]]
    middle = [tuple(point) for point in connection.get("waypoints", [])]
    start = _anchor(source, middle[0] if middle else _center(target))
    end = _anchor(target, middle[-1] if middle else _center(source))
    return [start, *middle, end]


def union_bounds(bounds: list[Bounds]) -> Bounds:
    if not bounds:
        return 0, 0, 1, 1
    left = min(x for x, _, _, _ in bounds)
    top = min(y for _, y, _, _ in bounds)
    span_x = max(x + width - left for x, _, width, _ in bounds)
    span_y = max(y + height - top for _, y, _, height in bounds)
    return left, top, span_x, span_y


def observe(diagram: Diagram) -> dict[str, Any]:
    """Return IDs, bounds, adjacency, drawn paths, and axis-aligned overlaps."""
    data = diagram.to_dict()
    shapes = data["shapes"]
    bounds = {item_id: shape_bounds(shapes[item_id]) for item_id in sorted(shapes)}
    paths = {}
    adjacency: dict[str, set[str]] = {shape_id: set() for shape_id in bounds}
    for item_id, connection in sorted(data["connections"].items()):
        source, target = connection["source"], connection["target"]
        paths[item_id] = route(connection, shapes)
        adjacency[source].add(target)
        adjacency[target].add(source)

    overlaps = []
    ordered = sorted(bounds, key=lambda shape_id: (bounds[shape_id][0], shape_id))
    for index, first_id in enumerate(ordered):
        x, y, width, height = bounds[first_id]
        for other_index in range(index + 1, len(ordered)):
            second_id = ordered[other_index]
            other_x, other_y, other_width, other_height = bounds[second_id]
            if other_x >= x + width:
                break
            overlap_width = min(x + width, other_x + other_width) - other_x
            top = max(y, other_y)
            overlap_height = min(y + height, other_y + other_height) - top
            if overlap_width > 0 and overlap_height > 0:
                overlaps.append({
                    "ids": sorted([first_id, second_id]),
                    "bounds": [other_x, top, overlap_width, overlap_height],
                })
    overlap_order = sorted(overlaps, key=lambda item: item["ids"])
    return {
        "bounds": bounds,
        "adjacency": {shape_id: sorted(neighbors) for shape_id, neighbors in adjacency.items()},
        "routes": paths,
        "canvas": union_bounds([*bounds.values(), *((x, y, 0, 0) for points in paths.values() for x, y in points)]),
        "bounding_box_overlaps": overlap_order,
    }
