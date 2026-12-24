import tempfile
import unittest
from compute.engine.store import Project
from compute.engine.jobs import Queue

class QueueIntervalTests(unittest.TestCase):
    def test_invalid_intervals(self):
        with tempfile.TemporaryDirectory() as root:
            q = Queue(Project(root,"demo"))
            q.add("job","local_inference")
            for ttl in (0,-1,float("nan"),float("inf")):
                with self.assertRaises(ValueError):
                    q.claim("local_inference","worker",ttl)
            q.claim("local_inference","worker",60)
            for delay in (-1,float("nan"),float("inf")):
                with self.assertRaises(ValueError):
                    q.defer("job","worker",delay)
                with self.assertRaises(ValueError):
                    q.heartbeat("job","worker",delay)
            q.finish("job","worker",True)
            self.assertEqual(q.all()["job"]["state"],"done")
