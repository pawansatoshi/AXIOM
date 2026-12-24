import tempfile
import unittest
from unittest.mock import patch
from compute.engine.knowledge_router import solve,try_question
from compute.engine.local_queue import tick
from compute.engine.store import Project
from compute.engine.jobs import Queue

class KnowledgeRouterTests(unittest.TestCase):
    def test_dispatch(self):
        self.assertEqual(solve("conversion",{"value":36,"source":"km/h","target":"m/s"})["answer"],"10")
        self.assertEqual(solve("statistics",{"values":[1,2,3]})["mean"],"2")
        self.assertEqual(solve("unknown",{})["status"],"unsupported")
        self.assertIsNone(try_question("explain photosynthesis"))
    def test_queue_without_model(self):
        with tempfile.TemporaryDirectory() as root:
            p=Project(root,"demo")
            Queue(p).add("math","local_inference",prompt="4*888")
            with patch("compute.engine.local_queue.route",side_effect=AssertionError("AI must not run")):
                result=tick(p,"unavailable")
            self.assertEqual(result["answer"],"3552")
            self.assertEqual(result["source"],"deterministic")
            self.assertEqual(Queue(p).all()["math"]["state"],"done")
