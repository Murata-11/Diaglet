from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import patch

from diaglet import Diagram, DiagramError, dumps, load, loads, save


def two_shapes() -> Diagram:
    diagram = Diagram()
    diagram.add_shape("input", x=0, y=-15, width=80, height=40, label="入力",
                      metadata={"approved": False, "details": [None, {"owner": "編集者"}]})
    diagram.add_shape("output", kind="ellipse", x=140, y=5, width=100, height=50)
    diagram.connect("flow", "input", "output", waypoints=[[110, 5], [110, 30]])
    return diagram


class CoreTest(unittest.TestCase):
    def test_rejects_invalid_ids_and_ids_shared_with_connections(self):
        diagram = two_shapes()
        for item_id, code in (("flow", "duplicate_id"), ("input", "duplicate_id"), ("x/y", "invalid_id")):
            with self.subTest(item_id=item_id), self.assertRaises(DiagramError) as error:
                diagram.add_shape(item_id, x=0, y=0, width=1, height=1)
            self.assertEqual(error.exception.code, code)

    def test_invalid_numbers_leave_diagram_unchanged(self):
        diagram = two_shapes()
        before = dumps(diagram)
        for x in (float("nan"), float("inf"), -float("inf"), 10**400, True):
            with self.subTest(x=x), self.assertRaises(DiagramError):
                diagram.update_geometry("input", x=x)
            self.assertEqual(dumps(diagram), before)
        with self.assertRaises(DiagramError):
            diagram.update_geometry("input", width=0)

    def test_reference_errors_and_explicit_delete(self):
        diagram = two_shapes()
        with self.assertRaises(DiagramError) as error:
            diagram.connect("broken", "unknown", "output")
        self.assertEqual(error.exception.as_dict()["path"], "/connections/broken/source")
        with self.assertRaises(DiagramError):
            diagram.delete_shape("input")
        diagram.disconnect("flow")
        diagram.delete_shape("input")
        self.assertNotIn("input", diagram.to_dict()["shapes"])

    def test_draft_commit_and_rollback_are_isolated(self):
        diagram = two_shapes()
        before = dumps(diagram)
        with self.assertRaises(DiagramError):
            with diagram.transaction() as draft:
                draft.update_geometry("input", x=10)
                draft.delete_shape("output")
        self.assertEqual(dumps(diagram), before)
        with diagram.transaction() as draft:
            draft.update_geometry("input", x=10)
            with self.assertRaises(DiagramError):
                diagram.set_label("input", "parent edit")
            self.assertEqual(dumps(diagram), before)
        committed = dumps(diagram)
        draft.disconnect("flow")
        self.assertEqual(dumps(diagram), committed)
        self.assertEqual(diagram.to_dict()["shapes"]["input"]["geometry"]["x"], 10)

    def test_inputs_and_snapshots_do_not_alias_diagram_state(self):
        metadata = {"list": [4]}
        diagram = Diagram()
        diagram.add_shape("first", x=0, y=0, width=1, height=1, metadata=metadata)
        diagram.duplicate_shape("first", "second")
        metadata["list"].append(5)
        snapshot = diagram.to_dict()
        snapshot["shapes"]["second"]["metadata"]["list"].append(6)
        for shape in diagram.to_dict()["shapes"].values():
            self.assertEqual(shape["metadata"], {"list": [4]})


class StorageTest(unittest.TestCase):
    def test_syntax_position_reaches_sdk_and_cli_without_changing_the_file(self):
        content = '{\r\n  "日本語😀": ,\r\n}'
        with self.assertRaises(json.JSONDecodeError) as native:
            json.loads(content)
        with self.assertRaises(DiagramError) as sdk:
            loads(content)
        expected = {"code": "invalid_json", "path": "", "message": str(native.exception),
                    "line": 2, "column": 11}
        self.assertEqual(sdk.exception.as_dict(), expected)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "broken.diaglet"
            original = content.encode("utf-8")
            path.write_bytes(original)
            with self.assertRaises(DiagramError) as file_sdk:
                load(path)
            self.assertEqual(file_sdk.exception.as_dict(), expected)
            cli = subprocess.run([sys.executable, "-m", "diaglet", "validate", str(path)],
                                 capture_output=True, text=True, check=False)
            self.assertEqual(cli.returncode, 1)
            self.assertEqual(cli.stdout, "")
            self.assertEqual(json.loads(cli.stderr), expected)
            self.assertEqual(path.read_bytes(), original)

    def test_errors_without_parser_positions_keep_the_original_fields(self):
        broken_reference = json.loads(dumps(two_shapes()))
        broken_reference["connections"]["flow"]["source"] = "missing"
        for code, content in (("duplicate_key", '{"version":1,"version":1}'),
                              ("invalid_number", '{"version":NaN}'),
                              ("missing_reference", json.dumps(broken_reference))):
            with self.subTest(code=code), self.assertRaises(DiagramError) as error:
                loads(content)
            self.assertEqual(error.exception.code, code)
            self.assertEqual(set(error.exception.as_dict()), {"code", "path", "message"})

    def test_sdk_to_disk_round_trip_preserves_unicode_and_metadata(self):
        diagram = two_shapes()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "example.diaglet"
            save(diagram, path)
            self.assertEqual(path.read_bytes(), dumps(diagram).encode("utf-8"))
            self.assertEqual(load(path).to_dict(), diagram.to_dict())
            self.assertEqual(dumps(load(path)), dumps(diagram))

    def test_stable_bytes_for_repeat_operations_and_input_key_order(self):
        original = dumps(two_shapes())
        self.assertEqual(dumps(two_shapes()), original)
        reordered = json.dumps(dict(reversed(list(json.loads(original).items()))))
        self.assertEqual(dumps(loads(reordered)), original)

    def test_replace_failure_preserves_old_file_and_removes_temporary(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "example.diaglet"
            diagram = two_shapes()
            save(diagram, path)
            old = path.read_bytes()
            files = set(path.parent.iterdir())
            diagram.set_label("input", "更改")
            with patch("diaglet.storage.os.replace", side_effect=PermissionError("simulated")):
                with self.assertRaises(DiagramError) as error:
                    save(diagram, path)
            self.assertEqual(error.exception.code, "write_failed")
            self.assertEqual(path.read_bytes(), old)
            self.assertEqual(set(path.parent.iterdir()), files)
            save(diagram, path)
            self.assertEqual(load(path).to_dict(), diagram.to_dict())

    def test_stale_save_preserves_the_first_edit_and_allows_explicit_retry(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "example.diaglet"
            save(two_shapes(), path)
            first, second = load(path), load(path)
            first.update_geometry("input", x=45)
            save(first, path)
            newer = path.read_bytes()
            second.update_geometry("input", y=30)
            with self.assertRaises(DiagramError) as error:
                save(second, path)
            self.assertEqual(error.exception.code, "save_conflict")
            self.assertEqual(error.exception.path, str(path))
            self.assertEqual(path.read_bytes(), newer)
            self.assertEqual(second.to_dict()["shapes"]["input"]["geometry"]["y"], 30)

            latest = load(path)
            latest.update_geometry("input", y=30)
            save(latest, path)
            geometry = load(path).to_dict()["shapes"]["input"]["geometry"]
            self.assertEqual((geometry["x"], geometry["y"]), (45, 30))

    def test_creation_repeated_saves_and_untracked_existing_file(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "example.diaglet"
            original = two_shapes()
            save(original, path)
            original.set_label("input", "保存後")
            save(original, path)
            save(original, path)
            previous = path.read_bytes()
            with self.assertRaises(DiagramError) as error:
                save(Diagram(), path)
            self.assertEqual(error.exception.code, "save_conflict")
            self.assertEqual(path.read_bytes(), previous)

    def test_competing_sdk_writers_have_one_winner(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "example.diaglet"
            save(two_shapes(), path)
            ready = Barrier(2)

            def edit(x):
                document = load(path)
                document.update_geometry("input", x=x)
                ready.wait(timeout=5)
                try:
                    save(document, path)
                except DiagramError as error:
                    return error.code, x
                return "saved", x

            with ThreadPoolExecutor(max_workers=2) as executor:
                results = dict(executor.map(edit, (45, 60)))
            self.assertEqual(set(results), {"saved", "save_conflict"})
            geometry = load(path).to_dict()["shapes"]["input"]["geometry"]
            self.assertEqual(geometry["x"], results["saved"])

    def test_rejects_unsafe_or_invalid_external_input(self):
        cases = {
            "duplicate_key": '{"version": 1, "version": 1}',
            "invalid_number": '{"version": NaN}',
            "unsupported_version": '{"version": 2, "shapes": {}, "connections": {}}',
            "invalid_json": '!!python/object/apply:os.system ["unexpected"]',
            "invalid_fields": '{"version": 1, "shapes": {}, "connections": {}, "execute": "anything"}',
        }
        for code, content in cases.items():
            with self.subTest(code=code), self.assertRaises(DiagramError) as error:
                loads(content)
            self.assertEqual(error.exception.code, code)
        with TemporaryDirectory() as directory:
            file = Path(directory) / "invalid.diaglet"
            file.write_bytes(b"\xff")
            with self.assertRaises(DiagramError) as error:
                load(file)
            self.assertEqual(error.exception.code, "invalid_encoding")

    def test_rejects_nonfinite_exponents_broken_references_and_surrogates(self):
        payload = json.loads(dumps(two_shapes()))
        payload["connections"]["flow"]["source"] = "missing"
        with self.assertRaises(DiagramError) as error:
            loads(json.dumps(payload))
        self.assertEqual(error.exception.code, "missing_reference")
        with self.assertRaises(DiagramError):
            loads(dumps(two_shapes()).replace('"width": 80', '"width": 1e999'))
        with self.assertRaises(DiagramError):
            loads(dumps(two_shapes()).replace("入力", "\\ud800"))
