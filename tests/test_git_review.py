import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest

from diaglet import Diagram, DiagramError, dumps, loads
from diaglet.editor import handle_request


GIT = shutil.which("git")


@unittest.skipUnless(GIT, "Git is required for local revision integration")
class GitReviewTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="diaglet-git-review-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.path = self.root / "space folder" / "diagram[1].diaglet"
        self.path.parent.mkdir()
        self.git("init", "--template=")

    def git(self, *args):
        environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
        environment.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                           GIT_ALLOW_PROTOCOL="", GIT_TERMINAL_PROMPT="0")
        return subprocess.check_output([
            GIT, "-c", "user.email=diaglet@example.invalid", "-c", "user.name=Diaglet Fixture",
            "-c", "commit.gpgSign=false", *args,
        ], cwd=self.root, env=environment, stderr=subprocess.DEVNULL)

    def commit(self, content: bytes, name: str = "fixture"):
        self.path.write_bytes(content)
        self.git("--literal-pathspecs", "add", "--", self.path.relative_to(self.root).as_posix())
        self.git("commit", "--no-verify", "-m", name)
        return self.git("rev-parse", "HEAD").decode("ascii").strip()

    @staticmethod
    def diagram(x):
        diagram = Diagram()
        diagram.add_shape("item", x=x, y=0, width=10, height=10)
        return dumps(diagram).encode("utf-8")

    def request(self, revision="HEAD"):
        opened = handle_request({"file": "open", "path": str(self.path)})
        return {"review": "compare", "base": str(self.path),
                "base_revision": opened["revision"], "git_revision": revision}

    def test_head_is_pinned_while_reviewing_and_apply_does_not_touch_git(self):
        old = self.commit(self.diagram(10))
        current = self.diagram(30)
        self.path.write_bytes(current)
        request = self.request()
        review = handle_request(request)
        self.assertEqual(review["git_commit"], old)
        self.assertEqual(review["changes"][0]["after"]["geometry"]["x"], 10)

        new = self.commit(self.diagram(60), "move HEAD")
        self.path.write_bytes(current)
        index = (self.root / ".git" / "index").read_bytes()
        pinned = {**request, "git_revision": old, "target_revision": review["target_revision"]}
        visual = handle_request({**pinned, "review": "visual", "filter": "all"})
        self.assertEqual(visual["visual"], review["visual"])
        result = handle_request({**pinned, "review": "apply", "selected": [["shapes", "item"]]})
        self.assertEqual(loads(result["document"]).to_dict()["shapes"]["item"]["geometry"]["x"], 10)
        self.assertEqual(self.path.read_bytes(), current)
        self.assertEqual((self.root / ".git" / "index").read_bytes(), index)
        self.assertEqual(self.git("rev-parse", "HEAD").decode("ascii").strip(), new)
        self.assertEqual(handle_request(self.request(old[:12]))["git_commit"], old)

        self.path.write_bytes(self.diagram(80))
        with self.assertRaises(DiagramError) as stale:
            handle_request({**pinned, "review": "apply", "selected": [["shapes", "item"]]})
        self.assertEqual(stale.exception.code, "stale_base")

    def test_rejects_invalid_revisions_missing_paths_and_invalid_diagrams(self):
        self.git("commit", "--allow-empty", "--no-verify", "-m", "no diagram")
        self.path.write_bytes(self.diagram(0))
        for revision, code in (
            ("--help", "invalid_git_revision"),
            ("HEAD~1", "invalid_git_revision"),
            ("f" * 40, "git_commit_missing"),
            ("HEAD", "git_path_missing"),
        ):
            with self.subTest(revision=revision), self.assertRaises(DiagramError) as error:
                handle_request(self.request(revision))
            self.assertEqual(error.exception.code, code)

        for contents, code in ((b"{broken", "invalid_git_diagram"), (b"\xff", "invalid_encoding")):
            commit = self.commit(contents)
            self.path.write_bytes(self.diagram(0))
            with self.subTest(code=code), self.assertRaises(DiagramError) as error:
                handle_request(self.request(commit))
            self.assertEqual(error.exception.code, code)

    def test_missing_blob_is_reported_with_no_remote_lookup(self):
        commit = self.commit(self.diagram(10))
        blob = self.git("rev-parse", f"HEAD:{self.path.relative_to(self.root).as_posix()}").decode().strip()
        loose_object = self.root / ".git" / "objects" / blob[:2] / blob[2:]
        # Git for Windows creates loose objects with the read-only attribute.
        loose_object.chmod(0o600)
        loose_object.unlink()
        self.path.write_bytes(self.diagram(30))
        with self.assertRaises(DiagramError) as error:
            handle_request(self.request(commit))
        self.assertEqual(error.exception.code, "git_blob_missing")
