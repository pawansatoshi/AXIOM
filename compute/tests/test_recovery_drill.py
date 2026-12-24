"""Real filesystem recovery drill: restore a queued task into a fresh workspace."""
import tempfile
import unittest
from pathlib import Path
from compute.engine.store import Project
from compute.engine.jobs import Queue
from compute.engine.offline_backup import save, restore

class RecoveryDrill(unittest.TestCase):
    def test_restore_queue_and_resume(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            original = Project(root/"primary", "demo")
            Queue(original).add("job", "local_inference", prompt="test")
            archive = root/"backup.tar.gz"
            digest = save(original.dir, archive)
            restore(archive, root/"recovery"/"demo", digest)
            recovered = Queue(Project(root/"recovery","demo"))
            key, job = recovered.claim("local_inference","recovery-worker",60)
            self.assertEqual(key,"job")
            self.assertEqual(job["params"]["prompt"],"test")
            recovered.finish(key,"recovery-worker",True,answer="fixture")
            self.assertEqual(recovered.all()[key]["state"],"done")
            self.assertEqual(Queue(original).all()[key]["state"],"queued")
