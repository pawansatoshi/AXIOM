import tempfile
import unittest
from pathlib import Path
from compute.engine.offline_backup import save, restore

class OfflineBackupTests(unittest.TestCase):
    def test_roundtrip_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            source = root / "source"
            source.mkdir()
            (source / "state.json").write_text('{"ok":true}')
            archive = root / "backup.xz"
            digest = save(source, archive)
            dest = root / "restored"
            restore(archive, dest, digest)
            self.assertEqual((dest / "state.json").read_bytes(), (source / "state.json").read_bytes())
            with self.assertRaises(FileExistsError):
                restore(archive, dest, digest)
            with self.assertRaises(ValueError):
                restore(archive, root / "bad", "0" * 64)
            self.assertFalse((root / "bad").exists())
