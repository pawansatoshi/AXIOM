"""Exercise real disk persistence across separate Python processes without cloud access."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

class RestartTests(unittest.TestCase):
    def test_queue_survives_process_restart(self):
        with tempfile.TemporaryDirectory() as root:
            setup = "from compute.engine.store import Project; from compute.engine.jobs import Queue; import sys; Queue(Project(sys.argv[1],'demo')).add('job','local_inference',prompt='test')"
            subprocess.run([sys.executable,"-c",setup,root],check=True,timeout=20)
            read = "from compute.engine.store import Project; from compute.engine.jobs import Queue; import sys,json; print(json.dumps(Queue(Project(sys.argv[1],'demo')).all()))"
            out = subprocess.check_output([sys.executable,"-c",read,root],timeout=20)
            self.assertEqual(json.loads(out)["job"]["state"],"queued")
            self.assertTrue((Path(root)/"demo"/"TASK_QUEUE.json").is_file())
