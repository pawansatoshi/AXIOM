import tempfile
import unittest
from pathlib import Path
from compute.engine.store import write_json, read_json, Project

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

    def test_project_names_are_portable_and_isolated(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in (None, 42, "", "..", "a/b", "a\\b", "C:drive"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    Project(folder, name)
            self.assertEqual(Project(folder, "axiom").dir, Path(folder) / "axiom")
