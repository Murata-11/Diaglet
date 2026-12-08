"""Visual reviews derived from the same ID-level changes as the SDK diff."""

from copy import deepcopy
from xml.etree import ElementTree as ET

from .core import Diagram
from .diff import DiagramDiff, compare
from .errors import DiagramError
from .geometry import union_bounds
from .render import _rasterize_svg, _scene, render_svg

_SVG = "http://www.w3.org/2000/svg"
_OPERATIONS = {
    "add": ("#087b48", "", "Added"),
    "remove": ("#b22825", "7 4", "Removed"),
    "modify": ("#995303", "2 4", "Modified"),
}


def review_rows(diff: DiagramDiff, operation: str) -> list[dict]:
    """Return the structural rows eligible for highlighting or selection."""
    if not isinstance(operation, str) or (operation != "all" and operation not in _OPERATIONS):
        raise DiagramError("invalid_filter", "/filter", "Choose all, add, remove, or modify")
    return [row for row in diff.to_dict()["changes"]
            if operation == "all" or row["operation"] == operation]


def _highlight(panel: ET.Element, side: str, selected: dict[str, dict]) -> None:
    overlay = ET.SubElement(panel, "g", {"fill": "none", "pointer-events": "none"})
    for record in list(panel):
        item_id = record.get("id")
        if item_id is None:
            continue
        # Keep unique SVG IDs across the two panels and retain the structural ID.
        record.set("id", f"{side}-{item_id}")
        record.set("data-record-id", item_id)
        row = selected.get(item_id)
        if row is None:
            continue
        primitive = record[0] if row["collection"] == "shapes" else record
        outline = deepcopy(primitive)
        for key in ("id", "data-record-id"):
            outline.attrib.pop(key, None)
        operation = row["operation"]
        color, dash, caption = _OPERATIONS[operation]
        outline.attrib.update({
            "fill": "none",
            "stroke": color,
            "stroke-width": "3",
            "stroke-dasharray": dash or "none",
            "vector-effect": "non-scaling-stroke",
        })
        group = ET.SubElement(overlay, "g", {
            "data-record-id": item_id,
            "data-collection": row["collection"],
            "data-operation": operation,
        })
        ET.SubElement(group, "title").text = f"{caption} {row['collection']} / {item_id}"
        group.append(outline)


def _render_review(before: Diagram, after: Diagram, rows: list[dict]) -> bytes:
    bounds = [*_scene(before)[2], *_scene(after)[2]]
    x, y, width, height = union_bounds(bounds)
    width, height = max(width, 1), max(height, 1)
    scale = min(1, 620 / (width + 40), 420 / (height + 40))
    panels = [ET.fromstring(render_svg(diagram, region=(x, y, width, height), padding=20,
                                       scale=scale, background="#ffffff"))
              for diagram in (before, after)]
    panel_width = max(130, int(panels[0].attrib["width"]))
    panel_height = int(panels[0].attrib["height"])
    total_width = 2 * panel_width + 24
    svg = ET.Element("svg", {
        "xmlns": _SVG, "viewBox": f"0 0 {total_width} {panel_height + 70}",
        "width": str(total_width), "height": str(panel_height + 70),
        "role": "img", "aria-labelledby": "review-title review-description",
    })
    ET.SubElement(svg, "title", id="review-title").text = "Visual diff"
    ET.SubElement(svg, "desc", id="review-description").text = (
        "Before and after on the same scale. Solid green means added, "
        "dashed red means removed, and dotted brown means modified."
    )
    ET.SubElement(svg, "rect", width="100%", height="100%", fill="#f1f5f9")
    labels = ET.SubElement(svg, "g", {"font-family": "sans-serif", "font-size": "12", "fill": "#172554"})
    for index, (side, panel) in enumerate(zip(("before", "after"), panels)):
        offset = 8 + index * (panel_width + 8)
        ET.SubElement(labels, "text", x=str(offset), y="18").text = side.capitalize()
        panel.attrib.update(x=str(offset), y="24")
        _highlight(panel, side, {row["id"]: row for row in rows if row[side] is not None})
        svg.append(panel)

    legend_y = panel_height + 47
    for index, (color, dash, caption) in enumerate(_OPERATIONS.values()):
        offset = 8 + index * 88
        ET.SubElement(labels, "line", {
            "x1": str(offset), "x2": str(offset + 17),
            "y1": str(legend_y - 4), "y2": str(legend_y - 4),
            "stroke": color, "stroke-width": "3", "stroke-dasharray": dash or "none",
        })
        ET.SubElement(labels, "text", x=str(offset + 21), y=str(legend_y)).text = caption
    # The outer SVG declares the namespace for its parsed render panels as well.
    for panel in panels:
        for node in panel.iter():
            if node.tag.startswith(f"{{{_SVG}}}"):
                node.tag = node.tag.split("}", 1)[1]
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True)


def render_diff_svg(before: Diagram, after: Diagram, *, operation: str = "all") -> bytes:
    """Render a deterministic before/after SVG with ID-level highlights."""
    return _render_review(before, after, review_rows(compare(before, after), operation))


def render_diff_png(before: Diagram, after: Diagram, *, operation: str = "all") -> bytes:
    """Rasterize the visual diff with the local Inkscape backend."""
    return _rasterize_svg(render_diff_svg(before, after, operation=operation))
