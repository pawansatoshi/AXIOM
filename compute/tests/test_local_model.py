import io
import json
import unittest
from unittest.mock import patch
from compute.engine.local_model import infer, NoRedirect

class LocalModelTests(unittest.TestCase):
    def test_loopback_only_request(self):
        with patch("compute.engine.local_model.urllib.request.build_opener") as build:
            opener = build.return_value
            opener.open.return_value = io.StringIO(json.dumps({"done": True, "response": "323"}))
            self.assertEqual(infer("local-test", "17 times 19"), "323")
            req = opener.open.call_args.args[0]
            self.assertEqual(req.full_url, "http://127.0.0.1:11434/api/generate")
            self.assertEqual(build.call_args.args[0].proxies, {})
            self.assertIsInstance(build.call_args.args[1], NoRedirect)
            self.assertFalse(json.loads(req.data)["stream"])

    def test_incomplete_inference_rejected(self):
        with patch("compute.engine.local_model.urllib.request.build_opener") as build:
            build.return_value.open.return_value = io.StringIO('{"done":false}')
            with self.assertRaises(RuntimeError):
                infer("local-test", "test")
