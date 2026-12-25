import hashlib
import io
import json
import math
import os
import sys
import tempfile
import time
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from compute.engine import cli_runner, jobs, offline_backup, quota, store


class SovereignHardeningTests(unittest.TestCase):
    def test_store_rejects_bad_project_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            for bad in ("", ".hidden", "_priv", "a/b", "a\\b", "c:proj", ".."):
                with self.assertRaises(ValueError, msg=f"Should reject {bad!r}"):
                    store.Project(tmp, bad)

    def test_store_write_json_cleans_temp_file_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "state.json"
            with self.assertRaises(TypeError):
                store.write_json(target, {"bad": object()})
            self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_jobs_reject_non_finite_and_non_positive_cost(self):
        with tempfile.TemporaryDirectory() as tmp:
            q = jobs.Queue(store.Project(tmp, "proj"))
            for val, cost in ((math.nan, 1.0), (math.inf, 1.0), (1.0, 0.0), (1.0, -2.0), (1.0, math.nan)):
                with self.assertRaises(ValueError):
                    q.add(f"k-{val}-{cost}", "eval", value=val, cost=cost)

    def test_jobs_expired_lease_cannot_finish_or_heartbeat(self):
        with tempfile.TemporaryDirectory() as tmp:
            q = jobs.Queue(store.Project(tmp, "proj"))
            q.add("j1", "eval")
            claimed = q.claim("eval", "w1", ttl=0)
            self.assertIsNotNone(claimed)
            time.sleep(0.01)
            with self.assertRaises(RuntimeError):
                q.heartbeat("j1", "w1", ttl=60)
            with self.assertRaises(RuntimeError):
                q.finish("j1", "w1", True)
            # Reclaimable immediately after expiry
            reclaimed = q.claim("eval", "w2", ttl=60)
            self.assertIsNotNone(reclaimed)
            self.assertEqual(reclaimed[1]["worker"], "w2")

    def test_quota_month_fails_closed_at_1000_result_limit(self):
        full_page = json.dumps({"workflow_runs": [{"id": i} for i in range(100)]}).encode()

        class FakeResp(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with mock.patch.object(urllib.request, "urlopen", side_effect=lambda *a, **k: FakeResp(full_page)):
            with self.assertRaises(RuntimeError):
                quota.month("owner/repo", "tok")

    def test_offline_backup_roundtrip_checksum_and_existing_dest(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            src.mkdir()
            (src / "a.json").write_text('{"ok": true}\n', encoding="utf-8")
            archive = Path(tmp) / "backup.tar.gz"
            digest = offline_backup.save(src, archive)
            self.assertEqual(digest, hashlib.sha256(archive.read_bytes()).hexdigest())

            # Bad checksum must fail without leaving destination behind
            bad_dest = Path(tmp) / "bad_restore"
            with self.assertRaises(ValueError):
                offline_backup.restore(archive, bad_dest, "0" * 64)
            self.assertFalse(bad_dest.exists())

            # Good restore succeeds
            dest = Path(tmp) / "restored"
            offline_backup.restore(archive, dest, digest)
            self.assertEqual((dest / "a.json").read_text(encoding="utf-8"), '{"ok": true}\n')

            # Refuses to overwrite existing directory
            with self.assertRaises(FileExistsError):
                offline_backup.restore(archive, dest, digest)

    def test_cli_runner_probe_and_fail_closed_qwen(self):
        info = cli_runner.probe()
        self.assertEqual(set(info.keys()), {"gemini", "qwen", "opencode", "aider", "goose", "ollama"})
        for entry in info.values():
            self.assertIn("installed", entry)
            self.assertEqual(entry["authenticated"], "unverified")
            self.assertEqual(entry["free_quota"], "unverified")

        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(RuntimeError):
                cli_runner.run_public_qwen()


if __name__ == "__main__":
    unittest.main()
