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
