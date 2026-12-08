import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from diaglet import Diagram, DiagramError, dumps, save
from diaglet.geometry import observe
from diaglet.render import render_png, render_svg

NS = {"svg": "http://www.w3.org/2000/svg"}


def diagram_with_overlap() -> Diagram:
    diagram = Diagram()
    diagram.add_shape("left", x=0, y=0, width=30, height=30, label="<script>&text",
                      style={"fill": "#ff9900", "stroke_width": 3})
    diagram.add_shape("right", x=20, y=0, width=20, height=30, kind="ellipse")
    diagram.connect("line", "left", "right", waypoints=[[12, -10], [45, -10]])
    return diagram


class ObservationTest(unittest.TestCase):
    def test_observation_is_detached_and_reports_bounds_routes_and_overlap(self):
        diagram = diagram_with_overlap()
        before = dumps(diagram)
        observed = observe(diagram)
        self.assertEqual(observed["bounding_box_overlaps"], [{"ids": ["left", "right"], "bounds": [20, 0, 10, 30]}])
        self.assertEqual(observed["canvas"], (0, -10, 45, 40))
        self.assertEqual(observed["adjacency"], {"left": ["right"], "right": ["left"]})
        self.assertEqual(observed["routes"]["line"][1:3], [(12, -10), (45, -10)])
        self.assertEqual(dumps(diagram), before)
        diagram.update_geometry("right", x=30)
        self.assertEqual(observe(diagram)["bounding_box_overlaps"], [])

    def test_svg_uses_the_observed_path_and_escapes_untrusted_text(self):
        diagram = diagram_with_overlap()
        svg = render_svg(diagram)
        self.assertEqual(svg, render_svg(diagram))
        xml = ET.fromstring(svg)
        path = xml.find("svg:polyline", NS)
        points = [tuple(map(float, pair.split(","))) for pair in path.attrib["points"].split()]
        self.assertEqual(points, observe(diagram)["routes"]["line"])
        label = xml.find(".//svg:tspan", NS)
        self.assertEqual(label.text, "<script>&text")
        self.assertNotIn(b"<script>", svg)
        self.assertNotIn(b"href=", svg)
        self.assertEqual(xml.find(".//svg:rect", NS).attrib["fill"], "#ff9900")

    def test_partial_render_controls_and_limits(self):
        diagram = diagram_with_overlap()
        viewport = ET.fromstring(render_svg(diagram, region=(2, 5, 8, 10), padding=1, scale=2,
                                            background="#fefefe"))
        self.assertEqual(viewport.attrib["width"], "20")
        self.assertEqual(viewport.attrib["height"], "24")
        self.assertEqual(viewport.attrib["viewBox"], "1 4 10 12")
        self.assertEqual(viewport.find("svg:rect", NS).attrib["fill"], "#fefefe")
        with self.assertRaises(DiagramError):
            render_svg(diagram, region=(0, 0, 8192, 8192))
        with self.assertRaises(DiagramError):
            render_svg(diagram, background="url(https://example.invalid/background.svg)")

    @unittest.skipUnless(shutil.which("inkscape"), "Inkscape is required for PNG integration")
    def test_real_png_rasterizer_produces_expected_dimensions(self):
        diagram = diagram_with_overlap()
        output = render_png(diagram, region=(0, 0, 30, 20), padding=0, scale=2, background="#ffffff")
        self.assertTrue(output.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(output[12:16], b"IHDR")
        self.assertEqual(struct.unpack(">II", output[16:24]), (60, 40))

    def test_cli_uses_saved_document_and_preserves_source_bytes(self):
        with TemporaryDirectory() as directory:
            source = Path(directory) / "source.diaglet"
            output = source.with_suffix(".svg")
            save(diagram_with_overlap(), source)
            before = source.read_bytes()
            command = [sys.executable, "-m", "diaglet"]
            inspection = subprocess.check_output([*command, "inspect", os.fspath(source)])
            self.assertEqual(json.loads(inspection)["bounding_box_overlaps"][0]["ids"], ["left", "right"])
            subprocess.run([*command, "render", os.fspath(source), os.fspath(output)], check=True)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(ET.parse(output).getroot().tag, f"{{{NS['svg']}}}svg")
