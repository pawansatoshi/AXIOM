import tempfile
import unittest
from unittest.mock import patch
from compute.engine.store import Project
from compute.engine.jobs import Queue

class LeaseExpiryTests(unittest.TestCase):
    def test_expired_worker_cannot_renew_or_finish(self):
        with tempfile.TemporaryDirectory() as folder:
            q = Queue(Project(folder, "axiom"))
            q.add("job", "test")
            with patch("compute.engine.jobs.time.time", return_value=100):
                q.claim("test", "old", 10)
            with patch("compute.engine.jobs.time.time", return_value=111):
                with self.assertRaises(RuntimeError):
                    q.heartbeat("job", "old", 10)
                with self.assertRaises(RuntimeError):
                    q.finish("job", "old", True)
                key, job = q.claim("test", "new", 10)
                self.assertEqual(key, "job")
                self.assertEqual(job["attempts"], 2)
                q.finish("job", "new", True)
            self.assertEqual(q.all()["job"]["state"], "done")

    def test_invalid_scoring_cannot_poison_queue(self):
        with tempfile.TemporaryDirectory() as folder:
            q = Queue(Project(folder, "axiom"))
            for value, cost in [(1, 0), (1, -1), (float("nan"), 1), (1, float("inf"))]:
                with self.assertRaises(ValueError):
                    q.add("bad", "test", value=value, cost=cost)
            self.assertEqual(q.all(), {})
            self.assertTrue(q.add("valid", "test", value=2, cost=1))
