from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from diaglet import DiagramError, load, save
from diaglet.editor import handle_request


class EditorFileTest(unittest.TestCase):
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
