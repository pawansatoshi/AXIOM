import io
import unittest
from unittest.mock import patch
from compute.engine.local_health import health

class LocalHealthTests(unittest.TestCase):
    def test_inventory_is_not_inference_proof(self):
        with patch("compute.engine.local_health.urllib.request.build_opener") as build:
            build.return_value.open.return_value = io.StringIO('{"models":[{"name":"test:latest"}]}')
            self.assertEqual(health(), {"reachable": True, "models": ["test:latest"], "inference_verified": False})
    def test_unavailable(self):
        with patch("compute.engine.local_health.urllib.request.build_opener") as build:
            build.return_value.open.side_effect = OSError("offline")
            self.assertFalse(health()["reachable"])
