import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

@unittest.skipUnless(os.name == "posix", "POSIX signal test")
class RuntimeShutdownTests(unittest.TestCase):
    def test_sigterm_graceful_exit(self):
        with tempfile.TemporaryDirectory() as root:
            env = dict(os.environ, AXIOM_LOCAL_API_TOKEN="x"*32)
            proc = subprocess.Popen([sys.executable,"-m","compute.engine.local_runtime",root,"demo","--model","unused","--port","0"],env=env)
            try:
                deadline = time.monotonic()+10
                while time.monotonic()<deadline:
                    if list(Path(root).rglob("TASK_QUEUE.json")):
                        break
                    if proc.poll() is not None:
                        self.fail("runtime exited before readiness")
                    time.sleep(.05)
                else:
                    self.fail("runtime did not initialize queue")
                proc.send_signal(signal.SIGTERM)
                self.assertEqual(proc.wait(timeout=15),0)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
