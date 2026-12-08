import hashlib
import tempfile
import unittest
from pathlib import Path

from scripts.check_resvg_notice import check, tomllib, verify_official_inputs


@unittest.skipIf(tomllib is None, "development-only notice check needs Python 3.11+")
class NoticeCheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "crates/resvg").mkdir(parents=True)
        (self.root / "Cargo.toml").write_text(
            '[workspace]\ndefault-members = ["crates/resvg"]\n')
        (self.root / "crates/resvg/Cargo.toml").write_text(
            '[package]\nname = "resvg"\nversion = "0.51.0"\n'
            '[features]\ndefault = ["svgz", "text", "system-fonts", '
            '"memmap-fonts", "raster-images"]\n'
            'raster-images = ["gif", "image-webp", "dep:zune-jpeg"]\n')
        self.names = sorted({"resvg", "usvg", "svgtypes", "filtra", "gif", "helper",
                             "image-webp", "zune-jpeg", "tiny-skia", "png"})
        (self.root / "Cargo.lock").write_text(
            "version = 4\n" + "".join(
                f'[[package]]\nname = "{name}"\nversion = "0.1.0"\n'
                for name in self.names))
        self.log = self.root / "build.log"
        self.log.write_text(
            "##[group]Run cargo build --release\n"
            + "".join(f"Compiling {name} v0.1.0\n" for name in self.names)
            + "Finished `release` profile\n")

    def test_valid_local_inputs(self):
        self.assertEqual(check(self.root, self.log), len(self.names))

    def test_wrong_version_rejected(self):
        self.log.write_text(self.log.read_text().replace(
            "Compiling png v0.1.0", "Compiling png v0.2.0"))
        with self.assertRaisesRegex(ValueError, "absent from Cargo.lock"):
            check(self.root, self.log)

    def test_missing_default_feature_rejected(self):
        manifest = self.root / "crates/resvg/Cargo.toml"
        manifest.write_text(manifest.read_text().replace(
            '"memmap-fonts", "raster-images"', '"memmap-fonts"'))
        with self.assertRaisesRegex(ValueError, "default features changed"):
            check(self.root, self.log)

    def test_later_compilation_rejected(self):
        self.log.write_text(self.log.read_text() + "Compiling usvg v0.1.0\n")
        with self.assertRaisesRegex(ValueError, "outside first build"):
            check(self.root, self.log)

    def test_nonmajor_line_deleted_rejected_at_cli_gate(self):
        lock_sha = hashlib.sha256((self.root / "Cargo.lock").read_bytes()).hexdigest()
        log_sha = hashlib.sha256(self.log.read_bytes()).hexdigest()
        self.log.write_text(self.log.read_text().replace("Compiling helper v0.1.0\n", ""))
        with self.assertRaisesRegex(ValueError, "normalized first-build log SHA-256 mismatch"):
            verify_official_inputs(self.root, self.log,
                                   expected_lock_sha=lock_sha, expected_log_sha=log_sha)

    def test_lock_edit_rejected_at_cli_gate(self):
        lock = self.root / "Cargo.lock"
        lock_sha = hashlib.sha256(lock.read_bytes()).hexdigest()
        log_sha = hashlib.sha256(self.log.read_bytes()).hexdigest()
        lock.write_text(lock.read_text() + "\n")
        with self.assertRaisesRegex(ValueError, "v0.51.0 Cargo.lock SHA-256 mismatch"):
            verify_official_inputs(self.root, self.log,
                                   expected_lock_sha=lock_sha, expected_log_sha=log_sha)


if __name__ == "__main__":
    unittest.main()
