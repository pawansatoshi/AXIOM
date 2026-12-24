import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from compute.engine.local_worker import run

class LocalWorkerTests(unittest.TestCase):
    def test_durable_pause_and_private_default(self):
        with tempfile.TemporaryDirectory() as root:
            req, out = Path(root)/"request.json", Path(root)/"result.json"
            req.write_text(json.dumps({"id":"job-1","prompt":"test","confidential":False}))
            with patch("compute.engine.local_worker.route", return_value={"status":"paused"}) as route:
                result = run(req,out,"local")
                route.assert_called_once_with("test","local",confidential=True)
            self.assertEqual(json.loads(out.read_text()),result)
            self.assertEqual(result["id"],"job-1")
            with self.assertRaises(ValueError):
                run(req,req,"local")
