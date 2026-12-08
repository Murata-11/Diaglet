import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from diaglet import Diagram, dumps, save
from diaglet.debug import render_debug_svg
from diaglet.geometry import observe
from diaglet.render import render_svg


def add_endpoint(diagram, item_id, x, y):
    diagram.add_shape(item_id, x=x - 1, y=y - 1, width=2, height=2)


def horizontal(diagram, *, waypoints=None):
    add_endpoint(diagram, "left", 0, 0)
    add_endpoint(diagram, "right", 40, 0)
    diagram.connect("horizontal", "left", "right", waypoints=waypoints)


class ConnectionCrossingTest(unittest.TestCase):
    def test_transverse_crossing_uses_the_drawn_paths_and_is_deterministic(self):
        diagram = Diagram()
        horizontal(diagram, waypoints=[[20, 0], [20, 0]])
        add_endpoint(diagram, "top", 20, -20)
        add_endpoint(diagram, "bottom", 20, 20)
        diagram.connect("vertical", "top", "bottom", waypoints=[[20, 0]])
        before = dumps(diagram)
        original = render_svg(diagram)
        report = observe(diagram)
        self.assertEqual(report["connection_crossings"], [
            {"connection_ids": ["horizontal", "vertical"], "point": (20.0, 0.0)},
        ])
        plotted = ET.fromstring(original).findall("{http://www.w3.org/2000/svg}polyline")
        for line in plotted:
            points = [tuple(map(float, pair.split(","))) for pair in line.get("points").split()]
            self.assertEqual(points, report["routes"][line.get("id")])
        data = diagram.to_dict()
        data["connections"] = dict(reversed(list(data["connections"].items())))
        self.assertEqual(observe(Diagram(data)), report)
        self.assertEqual(dumps(diagram), before)
        self.assertEqual(render_svg(diagram), original)

    def test_crossing_without_waypoints_is_reported(self):
        diagram = Diagram()
        horizontal(diagram)
        add_endpoint(diagram, "top", 12, -8)
        add_endpoint(diagram, "bottom", 12, 8)
        diagram.connect("vertical", "top", "bottom")
        self.assertEqual(observe(diagram)["connection_crossings"][0]["point"], (12, 0))

    def test_non_crossings_include_touches_collinearity_and_shared_endpoint(self):
        for category in ("parallel", "collinear", "waypoint_touch", "end_contact", "shared"):
            with self.subTest(category=category):
                diagram = Diagram()
                horizontal(diagram)
                if category == "shared":
                    add_endpoint(diagram, "upper", 20, -10)
                    diagram.connect("other", "left", "upper")
                else:
                    if category == "waypoint_touch":
                        points, waypoints = ((12, -10), (28, -10)), [[20, 0]]
                    elif category == "end_contact":
                        points, waypoints = ((20, -10), (20, 1)), None
                    else:
                        y = 4 if category == "parallel" else 0
                        points, waypoints = ((12, y), (28, y)), None
                    add_endpoint(diagram, "first", *points[0])
                    add_endpoint(diagram, "second", *points[1])
                    diagram.connect("other", "first", "second", waypoints=waypoints)
                self.assertEqual(observe(diagram)["connection_crossings"], [])


class ConnectionCollisionTest(unittest.TestCase):
    def test_box_and_ellipse_passages_follow_their_actual_boundaries(self):
        diagram = Diagram()
        horizontal(diagram, waypoints=[[13, 0], [13, 0]])
        diagram.add_shape("box", x=10, y=-2, width=6, height=4)
        diagram.add_shape("oval", kind="ellipse", x=24, y=-2, width=10, height=8)
        diagram.add_shape("corner_only", kind="ellipse", x=17, y=0, width=5, height=6)
        diagram.add_shape("box_edge", x=18, y=0, width=3, height=3)
        report = observe(diagram)
        self.assertEqual(report["connection_shape_collisions"], [
            {"connection_id": "horizontal", "shape_id": "box", "entry": (10, 0), "exit": (16, 0)},
            {"connection_id": "horizontal", "shape_id": "oval",
             "entry": (24.669872981, 0), "exit": (33.330127019, 0)},
        ])

    def test_route_can_pass_through_same_shape_twice_and_skips_its_own_endpoints(self):
        diagram = Diagram()
        horizontal(diagram, waypoints=[[30, 0], [5, 0], [5, -10], [30, -10], [30, 0]])
        diagram.add_shape("box", x=10, y=-2, width=6, height=4)
        collisions = observe(diagram)["connection_shape_collisions"]
        self.assertEqual([(row["shape_id"], row["entry"], row["exit"]) for row in collisions], [
            ("box", (10, 0), (16, 0)), ("box", (16, 0), (10, 0)),
        ])

    def test_a_passage_can_start_at_a_connection_endpoint_inside_another_shape(self):
        diagram = Diagram()
        horizontal(diagram)
        diagram.add_shape("around_source", x=-3, y=-2, width=8, height=4)
        self.assertEqual(observe(diagram)["connection_shape_collisions"], [
            {"connection_id": "horizontal", "shape_id": "around_source", "entry": (1, 0), "exit": (5, 0)},
        ])

    def test_inspect_and_explicit_debug_output(self):
        diagram = Diagram()
        horizontal(diagram)
        add_endpoint(diagram, "top", 20, -10)
        add_endpoint(diagram, "bottom", 20, 10)
        diagram.connect("vertical", "top", "bottom")
        diagram.add_shape("obstacle", x=15, y=-2, width=3, height=4)
        normal = render_svg(diagram)
        debug = render_debug_svg(diagram)
        self.assertEqual(debug, render_debug_svg(diagram))
        tree = ET.fromstring(debug)
        self.assertEqual([node.get("data-kind") for node in tree.findall(".//*[@data-kind]")],
                         ["crossing", "entry", "exit"])
        self.assertNotIn(b"data-kind", normal)
        self.assertEqual(normal, render_svg(diagram))
        with TemporaryDirectory() as directory:
            source = Path(directory) / "fixture.diaglet"
            output = Path(directory) / "debug.svg"
            save(diagram, source)
            cli = [sys.executable, "-m", "diaglet"]
            report = json.loads(subprocess.check_output([*cli, "inspect", source]))
            self.assertEqual(report["connection_crossings"][0]["point"], [20, 0])
            self.assertEqual(report["connection_shape_collisions"][0]["entry"], [15, 0])
            subprocess.run([*cli, "render", source, output, "--debug"], check=True)
            self.assertEqual(output.read_bytes(), debug)
