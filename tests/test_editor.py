import base64
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from diaglet import Diagram, DiagramError, dumps, load, loads, save
from diaglet.editor import handle_request


class EditorFileTest(unittest.TestCase):
    def test_one_batch_move_matches_sdk_and_preserves_connections(self):
        diagram = Diagram()
        for shape_id, x in (("a", 0), ("b", 40), ("c", 80)):
            diagram.add_shape(shape_id, x=x, y=10, width=20, height=20,
                              metadata={"keep": shape_id})
        diagram.connect("link", "a", "c", waypoints=[[35, 50], [75, 50]])
        before = dumps(diagram)
        edit = {"operation": "move_many", "ids": ["a", "b"], "dx": 7, "dy": -3}
        after = handle_request({"document": before, "edit": edit})["document"]
        expected = Diagram(diagram.to_dict())
        with expected.transaction() as draft:
            draft.update_geometry("a", x=7, y=7)
            draft.update_geometry("b", x=47, y=7)
        self.assertEqual(loads(after).to_dict(), expected.to_dict())
        self.assertEqual(loads(after).to_dict()["shapes"]["c"], diagram.to_dict()["shapes"]["c"])
        self.assertEqual(loads(after).to_dict()["connections"], diagram.to_dict()["connections"])
        def route_points(text):
            svg = base64.b64decode(handle_request({"document": text})["image"])
            return ET.fromstring(svg).find("{http://www.w3.org/2000/svg}polyline").attrib["points"]
        self.assertNotEqual(route_points(before), route_points(after))
        self.assertIn("35,50 75,50", route_points(after))
        self.assertEqual(handle_request({"document": before, "edit": {**edit, "dx": 0, "dy": 0}})["document"],
                         before)
        for bad in (["a", "a"], ["a", "link"], ["a", "missing"]):
            with self.subTest(ids=bad), self.assertRaises(DiagramError):
                handle_request({"document": before, "edit": {**edit, "ids": bad}})
        with self.assertRaises(DiagramError):
            handle_request({"document": before, "edit": {**edit, "dx": 1_000_000}})
        self.assertEqual(dumps(diagram), before)

    def test_file_generation_survives_stateless_editor_calls_and_failed_save(self):
        with TemporaryDirectory() as directory:
            source = str(Path(directory) / "source.diaglet")
            text = handle_request({"file": "new"})["document"]
            save_request = {"file": "save", "path": source, "document": text, "revision": None}
            initial = handle_request(save_request)
            opened = handle_request({"file": "open", "path": source})
            self.assertEqual(opened["revision"], initial["revision"])
            local = handle_request({
                "document": opened["document"], "edit": {"operation": "add", "id": "local", "x": 0, "y": 0},
            })
            incoming = load(source)
            incoming.add_shape("incoming", x=10, y=20, width=30, height=40)
            save(incoming, source)
            disk = Path(source).read_bytes()
            with self.assertRaises(DiagramError) as conflict:
                handle_request({**save_request, **local, "revision": opened["revision"]})
            self.assertEqual(conflict.exception.code, "save_conflict")
            self.assertEqual(Path(source).read_bytes(), disk)

            recovered = str(Path(directory) / "recovered.diaglet")
            request = {**save_request, **local, "path": recovered}
            handle_request(request)
            self.assertIn("local", load(recovered).to_dict()["shapes"])
            revised = handle_request({"file": "open", "path": recovered})
            handle_request({**request, "revision": revised["revision"]})
            with self.assertRaises(DiagramError) as exists:
                handle_request(request)
            self.assertEqual(exists.exception.code, "save_conflict")
            self.assertEqual(Path(source).read_bytes(), disk)

    def test_review_lists_and_applies_saved_changes_without_writing_either_file(self):
        with TemporaryDirectory() as directory:
            base_path = Path(directory) / "base.diaglet"
            target_path = Path(directory) / "proposed.diaglet"
            base = Diagram()
            base.add_shape("a", x=0, y=0, width=10, height=10)
            base.add_shape("b", x=20, y=0, width=10, height=10)
            base.connect("link", "a", "b")
            save(base, base_path)
            target = Diagram(base.to_dict())
            target.disconnect("link")
            target.delete_shape("b")
            target.update_geometry("a", x=45)
            target.add_shape("c", x=80, y=0, width=10, height=10)
            save(target, target_path)
            base_bytes, target_bytes = base_path.read_bytes(), target_path.read_bytes()

            revision = handle_request({"file": "open", "path": str(base_path)})["revision"]
            request = {"base": str(base_path), "target": str(target_path), "base_revision": revision}
            review = handle_request({**request, "review": "compare"})
            self.assertEqual([(row["id"], row["operation"]) for row in review["changes"]],
                             [("a", "modify"), ("b", "remove"), ("c", "add"), ("link", "remove")])
            apply = {**request, "review": "apply", "target_revision": review["target_revision"]}
            with self.assertRaises(DiagramError) as hidden:
                handle_request({**apply, "filter": "modify", "selected": [["shapes", "c"]]})
            self.assertEqual(hidden.exception.code, "hidden_selection")
            with self.assertRaises(DiagramError) as reference:
                handle_request({**apply, "selected": [["shapes", "b"]]})
            self.assertEqual(reference.exception.code, "missing_reference")
            selection = [["shapes", "a"]]
            result = loads(handle_request({**apply, "selected": selection})["document"]).to_dict()
            self.assertEqual(result["shapes"]["a"]["geometry"]["x"], 45)
            self.assertEqual(set(result["shapes"]), {"a", "b"})
            self.assertIn("link", result["connections"])
            self.assertEqual((base_path.read_bytes(), target_path.read_bytes()), (base_bytes, target_bytes))

            target_path.write_bytes(target_bytes + b"\n")
            with self.assertRaises(DiagramError) as stale_target:
                handle_request({**apply, "selected": selection})
            self.assertEqual(stale_target.exception.code, "stale_target")
            base_path.write_bytes(base_bytes + b"\n")
            with self.assertRaises(DiagramError) as stale_base:
                handle_request({**apply, "selected": selection})
            self.assertEqual(stale_base.exception.code, "stale_base")
