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

from diaglet import Diagram, DiagramError, dumps, load, save
from diaglet.geometry import observe, search_connections, search_shapes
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
    def test_region_search_uses_closed_boxes_and_drawn_segments(self):
        diagram = Diagram()
        diagram.add_shape("left", x=-20, y=-5, width=10, height=10, label="共有")
        diagram.add_shape("right", x=110, y=-5, width=10, height=10)
        diagram.add_shape("touch", x=5, y=5, width=5, height=5, label="共有")
        diagram.add_shape("diagonal_start", x=-1, y=19, width=2, height=2)
        diagram.add_shape("diagonal_end", x=19, y=-1, width=2, height=2)
        diagram.connect("cross", "left", "right")
        diagram.connect("around", "left", "right", waypoints=[[0, 30], [100, 30]])
        diagram.connect("corner", "diagonal_start", "diagonal_end")

        # The cross has no waypoint in the region; around has an overlapping path box only.
        self.assertEqual(search_connections(diagram, region=(40, -1, 20, 2)), ["cross"])
        self.assertEqual(search_connections(diagram, region=(40, 10, 20, 5)), [])
        self.assertEqual(search_connections(diagram, region=(10, 10, 5, 5)), ["corner"])
        self.assertEqual(search_connections(diagram, source="left", region=(40, -1, 20, 2)), ["cross"])
        self.assertEqual(search_connections(diagram, id="around", region=(40, -1, 20, 2)), [])
        self.assertEqual(search_shapes(diagram, region=(10, 10, 5, 5)), ["touch"])
        self.assertEqual(search_shapes(diagram, label="共有", region=(10, 10, 5, 5)), ["touch"])
        self.assertEqual(search_shapes(diagram, id="left", region=(10, 10, 5, 5)), [])
        self.assertEqual(search_shapes(diagram), sorted(diagram.to_dict()["shapes"]))
        self.assertEqual(search_connections(diagram), ["around", "corner", "cross"])

        for search in (search_shapes, search_connections):
            for region, code in (((0, 0, 1), "invalid_region"),
                                 ((0, 0, -1, 1), "invalid_number"),
                                 ((0, 0, float("nan"), 1), "invalid_number"),
                                 ((0, 0, True, 1), "invalid_number")):
                with self.subTest(search=search.__name__, region=region), self.assertRaises(DiagramError) as error:
                    search(diagram, region=region)
                self.assertEqual(error.exception.code, code)

        with TemporaryDirectory() as directory:
            path = Path(directory) / "region.diaglet"
            save(diagram, path)
            disk = path.read_bytes()
            working = load(path)
            working.update_geometry("touch", x=200)
            before = dumps(working)
            revision = dict(working._file_revisions)
            self.assertEqual(search_shapes(working, region=(10, 10, 5, 5)), [])
            self.assertEqual(search_connections(working, region=(40, -1, 20, 2)), ["cross"])
            self.assertEqual(dumps(working), before)
            self.assertEqual(working._file_revisions, revision)
            self.assertEqual(path.read_bytes(), disk)

    def test_exact_search_is_sorted_read_only_and_sees_unsaved_changes(self):
        diagram = Diagram()
        for shape_id, x, kind, label in (("z", 0, "rectangle", "共有"),
                                         ("a", 50, "rectangle", "共有"),
                                         ("m", 100, "ellipse", "別")):
            diagram.add_shape(shape_id, kind=kind, x=x, y=0, width=20, height=20, label=label)
        diagram.connect("z_line", "z", "m")
        diagram.connect("a_line", "a", "m")
        self.assertEqual(search_shapes(diagram), ["a", "m", "z"])
        self.assertEqual(search_shapes(diagram, label="共有"), ["a", "z"])
        self.assertEqual(search_shapes(diagram, kind="rectangle", label="共有"), ["a", "z"])
        self.assertEqual(search_shapes(diagram, id="a", kind="rectangle", label="共有"), ["a"])
        self.assertEqual(search_shapes(diagram, id="a", kind="ellipse"), [])
        self.assertEqual(search_shapes(diagram, id="missing"), [])
        self.assertEqual(search_connections(diagram), ["a_line", "z_line"])
        self.assertEqual(search_connections(diagram, target="m"), ["a_line", "z_line"])
        self.assertEqual(search_connections(diagram, id="a_line", source="a", target="m"), ["a_line"])
        self.assertEqual(search_connections(diagram, source="a", target="z"), [])
        self.assertEqual(search_connections(diagram, source="missing"), [])
        self.assertEqual(search_connections(diagram, id="missing"), [])
        for search, filters, code in ((search_shapes, {"kind": "triangle"}, "unknown_kind"),
                                      (search_shapes, {"label": 3}, "invalid_text"),
                                      (search_connections, {"source": "bad/id"}, "invalid_id")):
            with self.subTest(filters=filters), self.assertRaises(DiagramError) as error:
                search(diagram, **filters)
            self.assertEqual(error.exception.code, code)

        with TemporaryDirectory() as directory:
            path = Path(directory) / "search.diaglet"
            save(diagram, path)
            disk = path.read_bytes()
            working = load(path)
            working.set_label("a", "未保存")
            before = dumps(working)
            revision = dict(working._file_revisions)
            self.assertEqual(search_shapes(working, label="未保存"), ["a"])
            self.assertEqual(search_shapes(working, label="共有"), ["z"])
            self.assertEqual(search_connections(working, target="m"), ["a_line", "z_line"])
            self.assertEqual(dumps(working), before)
            self.assertEqual(working._file_revisions, revision)
            self.assertEqual(path.read_bytes(), disk)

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
