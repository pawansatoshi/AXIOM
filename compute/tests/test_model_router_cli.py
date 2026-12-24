import io
import json
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch
from compute.engine.model_router import main

class RouterCliTests(unittest.TestCase):
    def test_private_default_and_explicit_public(self):
        env = {"AXIOM_LOCAL_MODEL": "local", "AXIOM_CUSTOM_ENDPOINT": "http://127.0.0.1:3001/v1", "AXIOM_CUSTOM_KEY": "test-key", "AXIOM_CUSTOM_MODEL": "free", "AXIOM_CUSTOM_FREE_ONLY_VERIFIED": "true"}
        for public in (False, True):
            with patch.dict("os.environ", env, clear=True), patch("sys.argv", ["router"] + (["--public"] if public else [])), patch("sys.stdin", io.StringIO("test")), patch("compute.engine.model_router.route", return_value={"status": "paused"}) as route, redirect_stdout(io.StringIO()) as out:
                self.assertEqual(main(), 2)
                self.assertEqual(route.call_args.kwargs["confidential"], not public)
                self.assertEqual(route.call_args.args[2][0]["name"], "CUSTOM")
                self.assertNotIn("test-key", out.getvalue())
                self.assertEqual(json.loads(out.getvalue())["status"], "paused")
