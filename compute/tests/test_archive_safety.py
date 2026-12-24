import io
import lzma
import tarfile
import tempfile
import unittest
from compute.engine.backup import unpack

class ArchiveSafetyTests(unittest.TestCase):
    def test_symlink_rejected(self):
        raw = io.BytesIO()
        with tarfile.open(fileobj=raw, mode="w") as t:
            entry = tarfile.TarInfo("link")
            entry.type = tarfile.SYMTYPE
            entry.linkname = "inside"
            t.addfile(entry)
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(ValueError):
                unpack(lzma.compress(raw.getvalue()), root)
