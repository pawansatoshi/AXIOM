import unittest
from unittest.mock import patch
from compute.engine.model_router import route, gateway_infer

class RouterTests(unittest.TestCase):
    def test_local_without_gateway(self):
        with patch("compute.engine.model_router.infer", return_value="ok"):
            self.assertEqual(route("test", "local")["source"], "local")

    def test_public_failover_and_private_isolation(self):
        routes = [{"name": n, "enabled": True, "free_only_verified": True, "endpoint": "http://127.0.0.1:3001/v1", "key": "test", "model": "free"} for n in ("FreeLLMAPI", "OmniRoute")]
        with patch("compute.engine.model_router.infer", side_effect=OSError), patch("compute.engine.model_router.gateway_infer", side_effect=[OSError(), "ok"]) as call:
            self.assertEqual(route("private", "local", routes)["status"], "paused")
            call.assert_not_called()
            self.assertEqual(route("public", "local", routes, confidential=False)["source"], "OmniRoute")

    def test_unverified_free_route_skipped(self):
        with patch("compute.engine.model_router.infer", side_effect=OSError), patch("compute.engine.model_router.gateway_infer") as call:
            self.assertEqual(route("public", "local", [{"enabled": True}], confidential=False)["status"], "paused")
            call.assert_not_called()

    def test_remote_endpoint_rejected(self):
        with self.assertRaises(ValueError):
            gateway_infer("https://example.com/v1", "test", "free", "test")
