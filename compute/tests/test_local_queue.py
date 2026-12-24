import tempfile
import unittest
from unittest.mock import patch
from compute.engine.local_queue import tick
from compute.engine.jobs import Queue
from compute.engine.store import Project

class LocalQueueTests(unittest.TestCase):
    def test_persistent_queue_execution(self):
        with tempfile.TemporaryDirectory() as root:
            p = Project(root, "demo")
            q = Queue(p)
            q.add("one", "local_inference", prompt="test")
            with patch("compute.engine.local_queue.route", return_value={"source":"local","answer":"ok"}) as route:
                self.assertEqual(tick(p,"model")["answer"],"ok")
                route.assert_called_once_with("test","model",confidential=True)
                self.assertIsNone(tick(p,"model"))
            self.assertEqual(Queue(Project(root,"demo")).all()["one"]["state"],"done")
