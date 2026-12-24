import hashlib
import tempfile
import unittest
from pathlib import Path
from compute.engine.offline_backup import restore

class RestoreFailureTests(unittest.TestCase):
    def test_invalid_archive_leaves_no_destination(self):
        with tempfile.TemporaryDirectory() as root:
            archive = Path(root)/"bad.tar.gz"
            data = b"not a tar archive"
            archive.write_bytes(data)
            dest = Path(root)/"restore"
            with self.assertRaises(Exception):
                restore(archive, dest, hashlib.sha256(data).hexdigest())
            self.assertFalse(dest.exists())
