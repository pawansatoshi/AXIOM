import tempfile
import unittest
from pathlib import Path
from compute.engine.store import write_json, read_json

class AtomicWriteTests(unittest.TestCase):
    def test_failed_serialization_preserves_previous_state(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "state.json"
            write_json(path, {"version": 1})
            with self.assertRaises(TypeError):
                write_json(path, {"bad": object()})
            self.assertEqual(read_json(path), {"version": 1})
            self.assertEqual(list(Path(folder).iterdir()), [path])

    def test_failed_first_write_leaves_no_partial_file(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "state.json"
            with self.assertRaises(TypeError):
                write_json(path, {"bad": object()})
            self.assertEqual(list(Path(folder).iterdir()), [])
