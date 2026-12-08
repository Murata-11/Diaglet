"""Headless SVG generation and PNG rasterization from the same SVG."""

import math
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree as ET

from .core import Diagram
from .errors import DiagramError
from .geometry import Bounds, route, shape_bounds, union_bounds
from .validation import COLOR, number

MAX_DIMENSION = 8192
MAX_PIXELS = 16_777_216


def _fmt(value: float) -> str:
    return str(value)


def _viewport(bounds: list[Bounds], region: Bounds | None, padding: float, scale: float) -> tuple[Bounds, int, int]:
    number(padding, "/padding", 0, 10_000)
    number(scale, "/scale", 0.0001, 100)
    if region is None:
        x, y, width, height = union_bounds(bounds)
    else:
        x, y, width, height = region
        for index, value in enumerate(region):
            number(value, f"/region/{index}", 0.001 if index >= 2 else -3_000_000, 3_000_000)
    width += 2 * padding
    height += 2 * padding
    pixels_x, pixels_y = math.ceil(width * scale), math.ceil(height * scale)
    if pixels_x > MAX_DIMENSION or pixels_y > MAX_DIMENSION or pixels_x * pixels_y > MAX_PIXELS:
        raise DiagramError("image_too_large", "", "Choose a smaller region or scale")
    return (x - padding, y - padding, width, height), pixels_x, pixels_y


def _scene(diagram: Diagram) -> tuple[dict, dict, list[Bounds]]:
    data = diagram.to_dict()
    shapes = data["shapes"]
    paths = {item_id: route(connection, shapes) for item_id, connection in sorted(data["connections"].items())}
    bounds = [shape_bounds(shape) for shape in shapes.values()]
    bounds.extend((x, y, 0, 0) for points in paths.values() for x, y in points)
    return shapes, paths, bounds


def render_svg(diagram: Diagram, *, region: Bounds | None = None, padding: float = 16,
               scale: float = 1, background: str | None = None) -> bytes:
    """Render a validated diagram or a cropped region as self-contained SVG."""
    if background is not None and (type(background) is not str or not COLOR.fullmatch(background)):
        raise DiagramError("invalid_color", "/background", "Expected #RRGGBB or #RRGGBBAA")

    shapes, paths, bounds = _scene(diagram)
    viewport, pixels_x, pixels_y = _viewport(bounds, region, padding, scale)
    svg = ET.Element("svg", {
        "xmlns": "http://www.w3.org/2000/svg",
        "viewBox": " ".join(map(_fmt, viewport)),
        "width": str(pixels_x),
        "height": str(pixels_y),
        "preserveAspectRatio": "none",
    })
    if background is not None:
        x, y, width, height = viewport
        ET.SubElement(svg, "rect", x=_fmt(x), y=_fmt(y), width=_fmt(width), height=_fmt(height), fill=background)

    for item_id, points in paths.items():
        ET.SubElement(svg, "polyline", {
            "id": item_id,
            "points": " ".join(f"{x},{y}" for x, y in points),
            "fill": "none",
            "stroke": "#334155",
            "stroke-width": "2",
            "stroke-linejoin": "round",
        })

    for item_id, shape in sorted(shapes.items()):
        x, y, width, height = shape_bounds(shape)
        style = shape.get("style", {})
        group = ET.SubElement(svg, "g", id=item_id, opacity=_fmt(style.get("opacity", 1)))
        attributes = {
            "fill": style.get("fill", "#e0f2fe"),
            "stroke": style.get("stroke", "#0369a1"),
            "stroke-width": _fmt(style.get("stroke_width", 2)),
        }
        if shape["kind"] == "rectangle":
            attributes.update(x=_fmt(x), y=_fmt(y), width=_fmt(width), height=_fmt(height))
            ET.SubElement(group, "rect", attributes)
        else:
            attributes.update(cx=_fmt(x + width / 2), cy=_fmt(y + height / 2),
                              rx=_fmt(width / 2), ry=_fmt(height / 2))
            ET.SubElement(group, "ellipse", attributes)

        label = shape.get("label", "")
        if label:
            lines = label.splitlines()
            font_size = style.get("font_size", 14)
            text = ET.SubElement(group, "text", {
                "xml:space": "preserve",
                "text-anchor": "middle",
                "font-family": "sans-serif",
                "font-size": _fmt(font_size),
                "fill": "#0f172a",
            })
            first_baseline = y + height / 2 + font_size * (0.35 - 0.6 * (len(lines) - 1))
            for index, line in enumerate(lines):
                span = ET.SubElement(text, "tspan", x=_fmt(x + width / 2),
                                     y=_fmt(first_baseline + font_size * 1.2 * index))
                span.text = line
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True)


def render_png(diagram: Diagram, *, region: Bounds | None = None, padding: float = 16,
               scale: float = 1, background: str | None = None) -> bytes:
    """Rasterize SDK-generated SVG with a local Inkscape executable."""
    svg = render_svg(diagram, region=region, padding=padding, scale=scale, background=background)
    return _rasterize_svg(svg)


def _rasterize_svg(svg: bytes) -> bytes:
    executable = shutil.which("inkscape")
    if executable is None:
        raise DiagramError("renderer_unavailable", "", "PNG rendering requires Inkscape on PATH")
    try:
        with TemporaryDirectory(prefix="diaglet-render-") as directory:
            home = Path(directory)
            input_path, output_path = home / "diagram.svg", home / "diagram.png"
            input_path.write_bytes(svg)
            environment = {**os.environ, "INKSCAPE_PROFILE_DIR": str(home / "profile")}
            subprocess.run([
                executable, "--export-type=png", f"--export-filename={output_path}", str(input_path),
            ], check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, env=environment)
            result = output_path.read_bytes()
    except (OSError, subprocess.SubprocessError) as error:
        raise DiagramError("render_failed", "", str(error)) from error
    if not result.startswith(b"\x89PNG\r\n\x1a\n"):
        raise DiagramError("render_failed", "", "Rasterizer did not produce a PNG")
    return result
