import tempfile
import unittest
from pathlib import Path
from compute.engine.knowledge_retrieval import initialize,search
class RetrievalTests(unittest.TestCase):
    def test_reference_search(self):
        with tempfile.TemporaryDirectory() as root:
            db=Path(root)/"knowledge.db"
            initialize(db,[{"title":"Fixture geography","source":"urn:test:1","license":"test fixture","excerpt":"A river flows downhill."}])
            self.assertEqual(search(db,"river")[0]["source"],"urn:test:1")
            self.assertEqual(search(db,"unmatched"),[])
            with self.assertRaises(FileExistsError):
                initialize(db,[])
