import shutil
import struct
import unittest
from xml.etree import ElementTree as ET

from diaglet import DiagramError, dumps
from diaglet.diff import compare
from diaglet.render import render_svg
from diaglet.visual_diff import render_diff_png, render_diff_svg
from test_diff import diagrams

NS = {"svg": "http://www.w3.org/2000/svg"}


def marked(panel):
    return {(element.get("data-collection"), element.get("data-record-id"), element.get("data-operation"))
            for element in panel.iter() if element.get("data-operation")}


class VisualDiffTest(unittest.TestCase):
    def test_highlights_match_structural_ids_in_shared_viewports(self):
        before, after = diagrams()
        prior = dumps(before), dumps(after), render_svg(before), compare(before, after).to_dict()
        svg = render_diff_svg(before, after)
        self.assertEqual(svg, render_diff_svg(before, after))
        root = ET.fromstring(svg)
        panels = root.findall("svg:svg", NS)
        self.assertEqual(len(panels), 2)
        self.assertEqual(panels[0].get("viewBox"), panels[1].get("viewBox"))
        ids = [element.get("id") for element in root.iter() if element.get("id") is not None]
        self.assertEqual(len(ids), len(set(ids)))
        expected = [
            {(row["collection"], row["id"], row["operation"]) for row in prior[3]["changes"]
             if row[side] is not None}
            for side in ("before", "after")
        ]
        self.assertEqual([marked(panel) for panel in panels], expected)
        self.assertEqual((dumps(before), dumps(after), render_svg(before), compare(before, after).to_dict()), prior)

    def test_filter_limits_highlights_while_preserving_context(self):
        before, after = diagrams()
        root = ET.fromstring(render_diff_svg(before, after, operation="remove"))
        panels = root.findall("svg:svg", NS)
        self.assertEqual(marked(panels[0]), {("shapes", "old", "remove"), ("connections", "remove", "remove")})
        self.assertEqual(marked(panels[1]), set())
        self.assertIsNotNone(panels[1].find(".//*[@data-record-id='new']"))
        with self.assertRaises(DiagramError) as error:
            render_diff_svg(before, after, operation="invalid")
        self.assertEqual(error.exception.code, "invalid_filter")

    @unittest.skipUnless(shutil.which("inkscape"), "Inkscape is required for visual diff PNG integration")
    def test_visual_diff_uses_existing_inkscape_rasterizer(self):
        before, after = diagrams()
        svg = ET.fromstring(render_diff_svg(before, after, operation="modify"))
        bitmap = render_diff_png(before, after, operation="modify")
        self.assertTrue(bitmap.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(bitmap[12:16], b"IHDR")
        self.assertEqual(struct.unpack(">II", bitmap[16:24]),
                         (int(svg.get("width")), int(svg.get("height"))))
