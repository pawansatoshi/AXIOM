import io
import json
import unittest
from unittest.mock import patch
from compute.engine.quota import month

class QuotaPaginationTests(unittest.TestCase):
    def test_truncated_listing_fails_closed(self):
        with patch("compute.engine.quota.urllib.request.urlopen", side_effect=lambda *a, **k: io.StringIO(json.dumps({"workflow_runs": [{}] * 100}))) as fetch:
            with self.assertRaisesRegex(RuntimeError, "1000-result"):
                month("owner/repo", "synthetic")
            self.assertEqual(fetch.call_count, 10)

    def test_complete_listing_returns_runs(self):
        with patch("compute.engine.quota.urllib.request.urlopen", return_value=io.StringIO(json.dumps({"workflow_runs": [{"id": 1}]}))):
            self.assertEqual(month("owner/repo", "synthetic"), [{"id": 1}])
