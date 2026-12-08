"""Geometric observations for the polylines used in diagram previews."""

from __future__ import annotations

from itertools import combinations
import math
from typing import TYPE_CHECKING, Iterator

if TYPE_CHECKING:
    from .geometry import Bounds, Point

_EPSILON = 1e-12
Segment = tuple["Point", "Point"]
Interval = tuple[float, float]


def _segments(points: list[Point]) -> list[Segment]:
    return [(start, end) for start, end in zip(points, points[1:]) if start != end]


def _box(segment: Segment) -> tuple[float, float, float, float]:
    (x0, y0), (x1, y1) = segment
    return min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)


def _overlaps(first: tuple[float, float, float, float], second: tuple[float, float, float, float]) -> bool:
    left, top, right, bottom = first
    other_left, other_top, other_right, other_bottom = second
    return left <= other_right and other_left <= right and top <= other_bottom and other_top <= bottom


def _point(segment: Segment, fraction: float) -> Point:
    (x0, y0), (x1, y1) = segment
    return round(x0 + (x1 - x0) * fraction, 9) + 0.0, round(y0 + (y1 - y0) * fraction, 9) + 0.0


def _intersection(first: Segment, second: Segment) -> Interval | None:
    (x, y), (end_x, end_y) = first
    (u, v), (end_u, end_v) = second
    dx, dy, du, dv = end_x - x, end_y - y, end_u - u, end_v - v
    determinant = dx * dv - dy * du
    if abs(determinant) <= _EPSILON * math.hypot(dx, dy) * math.hypot(du, dv):
        return None
    offset_x, offset_y = u - x, v - y
    t = (offset_x * dv - offset_y * du) / determinant
    s = (offset_x * dy - offset_y * dx) / determinant
    if -_EPSILON <= t <= 1 + _EPSILON and -_EPSILON <= s <= 1 + _EPSILON:
        return t, s
    return None


def _ray_angles(segments: list[Segment], index: int, fraction: float) -> tuple[float, float] | None:
    start, end = segments[index]
    if fraction <= _EPSILON:
        if index == 0:
            return None
        point, backward, forward = start, segments[index - 1][0], end
    elif fraction >= 1 - _EPSILON:
        if index == len(segments) - 1:
            return None
        point, backward, forward = end, start, segments[index + 1][1]
    else:
        dx, dy = end[0] - start[0], end[1] - start[1]
        return math.atan2(-dy, -dx), math.atan2(dy, dx)
    return (math.atan2(backward[1] - point[1], backward[0] - point[0]),
            math.atan2(forward[1] - point[1], forward[0] - point[0]))


def _alternating(first: tuple[float, float], second: tuple[float, float]) -> bool:
    angles = sorted([*((angle, 0) for angle in first), *((angle, 1) for angle in second)])
    for index, (angle, owner) in enumerate(angles):
        next_angle, next_owner = angles[(index + 1) % len(angles)]
        if owner == next_owner or (next_angle - angle) % math.tau <= _EPSILON:
            return False
    return True


def _crossing(first: list[Segment], second: list[Segment], i: int, j: int) -> Point | None:
    fractions = _intersection(first[i], second[j])
    if fractions is None:
        return None
    t, s = fractions
    if _EPSILON < t < 1 - _EPSILON and _EPSILON < s < 1 - _EPSILON:
        return _point(first[i], t)
    # At waypoints, only paths whose local rays alternate actually cross.
    a, b = _ray_angles(first, i, t), _ray_angles(second, j, s)
    if a is not None and b is not None and _alternating(a, b):
        return _point(first[i], min(1, max(0, t)))
    return None


def _rectangle_interval(start: Point, end: Point) -> Interval | None:
    # Coordinates use a centered unit box: both axes have bounds -1 to 1.
    low, high = 0.0, 1.0
    for initial, final in zip(start, end):
        delta = final - initial
        if delta == 0:
            if not -1 < initial < 1:
                return None
            continue
        a, b = sorted(((-1 - initial) / delta, (1 - initial) / delta))
        low, high = max(low, a), min(high, b)
        if high - low <= _EPSILON:
            return None
    return low, high


def _ellipse_interval(start: Point, end: Point) -> Interval | None:
    # In normalized coordinates, project onto the line through the unit circle.
    x, y = start
    dx, dy = end[0] - x, end[1] - y
    length = math.hypot(dx, dy)
    if length == 0:
        return None
    ux, uy = dx / length, dy / length
    distance = abs(x * uy - y * ux)
    if distance >= 1 - _EPSILON:
        return None
    along = -(x * ux + y * uy)
    half = math.sqrt((1 - distance) * (1 + distance))
    low, high = max(0.0, (along - half) / length), min(1.0, (along + half) / length)
    return (low, high) if high - low > _EPSILON else None


def _passages(segments: list[Segment], segment_boxes: list[tuple[float, float, float, float]],
              box: Bounds, kind: str) -> Iterator[tuple[Point, Point]]:
    x, y, width, height = box
    shape_box = (x, y, x + width, y + height)
    interval = _rectangle_interval if kind == "rectangle" else _ellipse_interval
    entry = None
    for segment, segment_box in zip(segments, segment_boxes):
        if _overlaps(segment_box, shape_box):
            start, end = ((2 * (px - x) / width - 1, 2 * (py - y) / height - 1) for px, py in segment)
            hit = interval(start, end)
        else:
            hit = None
        if entry is not None and (hit is None or hit[0] > _EPSILON):
            yield entry, _point(segment, 0)
            entry = None
        if hit is None:
            continue
        low, high = hit
        if entry is None:
            entry = _point(segment, low)
        if high < 1 - _EPSILON:
            yield entry, _point(segment, high)
            entry = None
    if entry is not None:
        yield entry, _point(segments[-1], 1)


def connection_observations(paths: dict, connections: dict, shapes: dict, bounds: dict) -> tuple[list[dict], list[dict]]:
    """Return transverse polyline crossings and open-interior passages through other shapes."""
    segments = {item_id: _segments(path) for item_id, path in paths.items()}
    boxes = {item_id: [_box(segment) for segment in items] for item_id, items in segments.items()}
    crossings = []
    for first, second in combinations(sorted(segments), 2):
        points = set()
        for i, a_box in enumerate(boxes[first]):
            for j, b_box in enumerate(boxes[second]):
                if _overlaps(a_box, b_box):
                    point = _crossing(segments[first], segments[second], i, j)
                    if point is not None:
                        points.add(point)
        for point in sorted(points):
            crossings.append({"connection_ids": [first, second], "point": point})

    collisions = []
    for connection_id in sorted(connections):
        connection = connections[connection_id]
        endpoints = {connection["source"], connection["target"]}
        for shape_id in sorted(shapes.keys() - endpoints):
            passages = _passages(segments[connection_id], boxes[connection_id],
                                 bounds[shape_id], shapes[shape_id]["kind"])
            for entry, exit in passages:
                collisions.append({"connection_id": connection_id, "shape_id": shape_id, "entry": entry, "exit": exit})
    return crossings, collisions
