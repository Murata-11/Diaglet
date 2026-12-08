import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from diaglet import Diagram, DiagramError, dumps, load, loads, save
from diaglet.diff import apply_changes, compare


def diagrams() -> tuple[Diagram, Diagram]:
    base = Diagram()
    base.add_shape("start", x=0, y=0, width=30, height=20, metadata={"checked": True})
    base.add_shape("old", x=60, y=0, width=30, height=20)
    base.add_shape("stay", x=120, y=0, width=30, height=20)
    base.connect("remove", "start", "old")
    base.connect("reshape", "start", "stay")

    target = Diagram(base.to_dict())
    target.update_geometry("start", x=10)
    target.disconnect("remove")
    target.delete_shape("old")
    target.add_shape("new", x=60, y=5, width=40, height=20)
    target.connect("add", "start", "new")
    target.disconnect("reshape")
    target.connect("reshape", "start", "stay", waypoints=[[80, 20]])
    return base, target


class StructuralDiffTest(unittest.TestCase):
    def test_report_has_added_removed_and_modified_rows_for_both_collections(self):
        base, target = diagrams()
        base_bytes, target_bytes = dumps(base), dumps(target)
        diff = compare(base, target)
        report = diff.to_dict()
        self.assertEqual(json.loads(json.dumps(report)), report)
        rows = report["changes"]
        self.assertEqual([(row["collection"], row["id"], row["operation"]) for row in rows], [
            ("shapes", "new", "add"), ("shapes", "old", "remove"), ("shapes", "start", "modify"),
            ("connections", "add", "add"), ("connections", "remove", "remove"),
            ("connections", "reshape", "modify"),
        ])
        self.assertIsNone(rows[0]["before"])
        self.assertIsNone(rows[1]["after"])
        self.assertEqual(rows[2]["before"]["geometry"]["x"], 0)
        self.assertEqual(rows[2]["after"]["geometry"]["x"], 10)
        self.assertEqual(rows[-1]["after"]["waypoints"], [[80, 20]])

        # Inspection output is detached from what apply_changes will use.
        rows[2]["after"]["geometry"]["x"] = 999
        self.assertEqual(diff.to_dict()["changes"][2]["after"]["geometry"]["x"], 10)
        self.assertEqual(dumps(base), base_bytes)
        self.assertEqual(dumps(target), target_bytes)

    def test_apply_only_selected_rows_leaves_both_originals_unchanged(self):
        base, target = diagrams()
        base_bytes, target_bytes = dumps(base), dumps(target)
        diff = compare(base, target)
        result = apply_changes(base, diff, [("shapes", "start")])

        expected = Diagram(base.to_dict())
        expected.update_geometry("start", x=10)
        self.assertEqual(dumps(result), dumps(expected))
        self.assertEqual(dumps(apply_changes(base, diff, [])), base_bytes)

        result.update_geometry("start", y=75)
        self.assertEqual(dumps(base), base_bytes)
        self.assertEqual(dumps(target), target_bytes)

    def test_report_and_apply_are_independent_of_key_and_selection_order(self):
        base, target = diagrams()
        alternate_data = base.to_dict()
        alternate_data["shapes"] = dict(reversed(list(alternate_data["shapes"].items())))
        alternate = Diagram(alternate_data)
        diff = compare(base, target)
        self.assertEqual(compare(alternate, loads(dumps(target))).to_dict(), diff.to_dict())

        keys = [(row["collection"], row["id"]) for row in diff.to_dict()["changes"]]
        self.assertEqual(dumps(apply_changes(base, diff, keys)), dumps(target))
        self.assertEqual(dumps(apply_changes(alternate, diff, reversed(keys))), dumps(target))
        self.assertEqual(dumps(apply_changes(base, diff, keys + [keys[0]])), dumps(target))

    def test_rejects_stale_base_even_when_unselected_record_has_changed(self):
        base, target = diagrams()
        diff = compare(base, target)
        base.update_geometry("stay", y=10)
        before = dumps(base)
        with self.assertRaises(DiagramError) as error:
            apply_changes(base, diff, [("shapes", "start")])
        self.assertEqual(error.exception.code, "stale_base")
        self.assertEqual(dumps(base), before)

    def test_partial_apply_rejects_broken_references_and_unknown_keys(self):
        base, target = diagrams()
        diff = compare(base, target)
        base_bytes, target_bytes = dumps(base), dumps(target)
        for key, code, path in (
            (("shapes", "old"), "missing_reference", "/connections/remove/target"),
            (("connections", "add"), "missing_reference", "/connections/add/target"),
            (("shapes", "stay"), "unknown_change", "/shapes/stay"),
        ):
            with self.subTest(key=key), self.assertRaises(DiagramError) as error:
                apply_changes(base, diff, [key])
            self.assertEqual((error.exception.code, error.exception.path), (code, path))
            self.assertEqual(dumps(base), base_bytes)
            self.assertEqual(dumps(target), target_bytes)

        result = apply_changes(base, diff, [("shapes", "old"), ("connections", "remove")])
        self.assertNotIn("old", result.to_dict()["shapes"])
        self.assertNotIn("remove", result.to_dict()["connections"])

    def test_rejected_selection_reports_the_same_error_regardless_of_order(self):
        base = Diagram()
        base.add_shape("source", x=0, y=0, width=10, height=10)
        base.add_shape("target", x=20, y=0, width=10, height=10)
        base.connect("z-edge", "source", "target")
        base.connect("a-edge", "source", "target")
        target = Diagram(base.to_dict())
        target.disconnect("a-edge")
        target.disconnect("z-edge")
        target.delete_shape("target")
        alternate = loads(dumps(base))
        diff = compare(base, target)

        selected = [("shapes", "target"), ("shapes", "source")]
        for original, selection in ((base, selected), (alternate, reversed(selected))):
            with self.assertRaises(DiagramError) as error:
                apply_changes(original, diff, selection)
            self.assertEqual(error.exception.path, "/shapes/source")
        for original in (base, alternate):
            with self.assertRaises(DiagramError) as error:
                apply_changes(original, diff, [("shapes", "target")])
            self.assertEqual(error.exception.path, "/connections/a-edge/target")

    def test_json_values_that_python_compares_equal_are_reported(self):
        base, _ = diagrams()
        changed = base.to_dict()
        changed["shapes"]["start"]["metadata"]["checked"] = 1
        target = Diagram(changed)
        diff = compare(base, target)
        self.assertEqual(len(diff.to_dict()["changes"]), 1)
        result = apply_changes(base, diff, [("shapes", "start")])
        self.assertIs(type(result.to_dict()["shapes"]["start"]["metadata"]["checked"]), int)

    def test_result_can_save_against_the_observed_file_revision(self):
        initial, target = diagrams()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "diff.diaglet"
            save(initial, path)
            base = load(path)
            original = path.read_bytes()
            diff = compare(base, target)
            result = apply_changes(base, diff, [("shapes", "start")])
            self.assertEqual(path.read_bytes(), original)
            save(result, path)
            self.assertEqual(load(path).to_dict(), result.to_dict())
            with self.assertRaises(DiagramError) as error:
                save(base, path)
            self.assertEqual(error.exception.code, "save_conflict")

            newer = apply_changes(result, compare(result, target), [("shapes", "new")])
            concurrent = load(path)
            concurrent.set_label("stay", "other editor")
            save(concurrent, path)
            with self.assertRaises(DiagramError) as error:
                save(newer, path)
            self.assertEqual(error.exception.code, "save_conflict")
            self.assertEqual(load(path).to_dict(), concurrent.to_dict())
