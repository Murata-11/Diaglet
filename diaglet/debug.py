"""Explicit diagnostic previews of reported connection observations."""

from xml.etree import ElementTree as ET

from .core import Diagram
from .geometry import Bounds, Point, observe
from .render import _rasterize_svg, render_svg

_SVG = "{http://www.w3.org/2000/svg}"


def _marker(group: ET.Element, point: Point, kind: str, ids: list[str], radius: float) -> None:
    x, y = point
    color = "#b22825" if kind == "crossing" else "#995303"
    attributes = {
        "data-kind": kind,
        "fill": "white",
        "stroke": color,
        "stroke-width": "2",
        "vector-effect": "non-scaling-stroke",
    }
    if kind == "crossing":
        marker = ET.SubElement(group, f"{_SVG}circle", attributes, cx=str(x), cy=str(y), r=str(radius))
    else:
        marker = ET.SubElement(group, f"{_SVG}rect", attributes, x=str(x - radius), y=str(y - radius),
                               width=str(2 * radius), height=str(2 * radius))
    ET.SubElement(marker, f"{_SVG}title").text = f"{kind}: {' / '.join(ids)} at ({x}, {y})"


def render_debug_svg(diagram: Diagram, *, region: Bounds | None = None, padding: float = 16,
                     scale: float = 1, background: str | None = None) -> bytes:
    """Draw crossing and passage endpoint markers over the ordinary SVG."""
    svg = ET.fromstring(render_svg(diagram, region=region, padding=padding, scale=scale, background=background))
    report = observe(diagram)
    width = float(svg.get("viewBox").split()[2])
    radius = 4 * width / int(svg.get("width"))
    group = ET.SubElement(svg, f"{_SVG}g", {"aria-label": "Connection diagnostics"})
    for crossing in report["connection_crossings"]:
        _marker(group, crossing["point"], "crossing", crossing["connection_ids"], radius)
    for collision in report["connection_shape_collisions"]:
        ids = [collision["connection_id"], collision["shape_id"]]
        for endpoint in ("entry", "exit"):
            _marker(group, collision[endpoint], endpoint, ids, radius)
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True)


def render_debug_png(diagram: Diagram, *, region: Bounds | None = None, padding: float = 16,
                     scale: float = 1, background: str | None = None) -> bytes:
    """Rasterize the explicitly requested diagnostic preview."""
    return _rasterize_svg(render_debug_svg(diagram, region=region, padding=padding,
                                           scale=scale, background=background))
