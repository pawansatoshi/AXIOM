import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from compute.engine import backup

class BackupCommitTests(unittest.TestCase):
    def test_pointer_only_published_after_finish(self):
        for fail in (False, True):
            with self.subTest(fail=fail), tempfile.TemporaryDirectory() as folder:
                Path(folder, "state.json").write_text("{}")
                calls = []
                def tool(name, **kwargs):
                    calls.append(name)
                    if name == "task_create":
                        return {"id": "test", "status": "queued"}
                    if name == "task_claim":
                        return {"lease": "test"}
                    if name == "task_finish" and fail:
                        raise RuntimeError("finish failed")
                    return {}
                with patch.object(backup, "pointer", return_value=None), patch.object(backup, "fetch", side_effect=lambda *args: backup.pack(folder)), patch.object(backup.gateway, "tool", side_effect=tool):
                    if fail:
                        with self.assertRaisesRegex(RuntimeError, "finish failed"):
                            backup.save("test", folder)
                        self.assertNotIn("memory_save", calls)
                    else:
                        backup.save("test", folder)
                        self.assertLess(calls.index("task_finish"), calls.index("memory_save"))

    def test_unchanged_backup_still_requires_integrity_check(self):
        import hashlib
        with tempfile.TemporaryDirectory() as folder:
            data = backup.pack(folder)
            sha = hashlib.sha256(data).hexdigest()
            with patch.object(backup, "pointer", return_value={"task": "old", "sha256": sha, "at": "test"}), patch.object(backup, "fetch", return_value=b"corrupt") as fetch:
                with self.assertRaises(SystemExit):
                    backup.save("test", folder)
                fetch.assert_called_once_with("old", sha)
