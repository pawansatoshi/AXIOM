import base64
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "workers/parl")]
from engine import kaggle, registry, store  # noqa: E402
from engine.jobs import Queue  # noqa: E402
import cloud_cycle  # noqa: E402
import worker  # noqa: E402


def score(path):
    n = int(Path(path).read_text())
    if n < 0:
        raise ValueError("invalid")
    return n


class Engine(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = {"full_name": "me/A", "visibility": "public"}
        registry.sync(self.root, [self.repo])
        self.p = store.Project(self.root, "A")

    def candidate(self, n, name="c.txt"):
        f = self.root / name
        f.write_text(str(n))
        return f

    def test_registry_keeps_existing_data(self):
        self.p.path("MISSION.md").write_text("mine")
        self.assertEqual(registry.sync(self.root, [self.repo, {"full_name": "me/B", "visibility": "private"}]), ["B"])
        self.assertEqual(self.p.path("MISSION.md").read_text(), "mine")

    def test_projects_cannot_escape(self):
        for bad in ("../A", "_SYSTEM", ".x", "a/b", ""):
            with self.assertRaises(ValueError):
                store.Project(self.root, bad)
        with self.assertRaises(ValueError):
            self.p.path("..", "B", "x")

    def test_promotion_rejects_regressions_and_invalid(self):
        self.assertEqual(self.p.promote("c", self.candidate(10), score, "t"), (True, 10))
        self.assertEqual(self.p.promote("c", self.candidate(10), score, "t"), (False, 10))
        self.assertEqual(self.p.promote("c", self.candidate(12), score, "t"), (False, 10))
        with self.assertRaises(ValueError):
            self.p.promote("c", self.candidate(-1), score, "t")
        self.assertEqual(self.p.recover("c")[1], 10)

    def test_recovery_skips_corrupt_checkpoint(self):
        self.p.promote("c", self.candidate(10), score, "t")
        self.p.promote("c", self.candidate(8), score, "t")
        self.p.recover("c")[0].write_text("7")
        self.assertEqual(self.p.recover("c")[1], 10)

    def test_concurrent_promotions_keep_the_best(self):
        ts = [threading.Thread(target=self.p.promote, args=("c", self.candidate(n, f"{n}"), score, "t"))
              for n in (9, 5, 7, 6, 8)]
        [t.start() for t in ts]
        [t.join() for t in ts]
        self.assertEqual(self.p.recover("c")[1], 5)
        self.assertEqual(len(self.p.history()), 5)

    def test_queue_is_idempotent_and_retries_dead_workers(self):
        q = Queue(self.p)
        self.assertTrue(q.add("j", "k", value=1))
        self.assertFalse(q.add("j", "k"))
        q.add("better", "k", value=5)
        self.assertEqual(q.claim("k", "w", 60)[0], "better")
        self.assertEqual(q.claim("k", "w1", -1)[0], "j")
        self.assertEqual(q.claim("k", "w2", 60)[0], "j")
        with self.assertRaises(RuntimeError):
            q.finish("j", "w1", True)
        q.finish("j", "w2", True)
        self.assertIsNone(q.claim("k", "w3", 60))

    def test_no_submission_call(self):
        with self.assertRaises(ValueError):
            kaggle.call("CreateSubmission", {})

    def test_replay_rejects_bad_programs(self):
        p = {"start": [3], "targets": [1, 6], "limit": 10, "registers": 48}
        self.assertEqual(worker.replay(p, [["/", 0, 0, 1], ["+", 0, 0, 2]]), 2)
        for bad in ([["+", 0, 0, 2]], [["+", 0, 5, 2]], [["-", 0, 0, 1]], [["*", 0, 0, 1], ["*", 1, 1, 1]],
                    [["^", 0, 0, 1]], [["+", 0, 0, 48]], [["+", 0, 0, 1], ["/", 0, 1, 2]]):
            with self.assertRaises(ValueError):
                worker.replay(p, bad)

    def cycle(self, status, files=None, restart=False, private=True):
        out = self.root / "results"
        out.mkdir(exist_ok=True)

        def outputs(slug, folder):
            for n, v in (files or {}).items():
                (folder / n).write_text(json.dumps(v))
        with mock.patch.multiple(kaggle, username=lambda: "me", status=mock.Mock(**status), outputs=outputs,
                                 is_private=lambda s: private, push=mock.Mock(return_value={"version": 2})):
            text = cloud_cycle.step(out, 39600, restart)
            return text, kaggle.push.call_args

    def test_cycle_starts_with_a_trial_and_leaves_running_jobs_alone(self):
        text, push = self.cycle({"side_effect": kaggle.NotFound("404")})
        self.assertIn("300 seconds", text)
        self.assertEqual(push.args[4], ["santa-2026"])
        for s in ({}, {"status": "RUNNING"}, {"status": "CANCEL_ACKNOWLEDGED"}):
            self.assertIsNone(self.cycle({"return_value": s})[1])

    def test_cycle_continues_from_the_shortest_lengths(self):
        job = json.loads((ROOT / "workers/parl/job/lengths.json").read_text())
        done = {**job, "scored_0001": 1, "scored_0002": 10**6}
        text, push = self.cycle({"return_value": {"status": "COMPLETE"}},
                                {"best_lengths.json": done, "heartbeat.json": {"seed": 4}})
        self.assertIn("39600 seconds", text)
        packed = json.loads(json.loads(push.args[2].split("json.loads(")[1].split(")\n")[0]))
        sent = json.loads(base64.b64decode(packed["lengths.json"]))
        self.assertEqual((sent["scored_0001"], sent["scored_0002"]), (1, job["scored_0002"]))
        self.assertIn("--seed 5", push.args[2])

    def test_cycle_stops_on_failure_or_public_notebook(self):
        with self.assertRaises(SystemExit):
            self.cycle({"return_value": {"status": "ERROR"}})
        with self.assertRaises(SystemExit):
            self.cycle({"side_effect": kaggle.NotFound("404")}, private=False)

    def test_worker_resumes_after_kill(self):
        d = self.root / "w"
        d.mkdir()
        (d / "p.csv").write_text('id,starting_values,targets,value_limit,registers\n'
                                 'x,[3],"[1, 6]",10,48\ny,[3],"[1, 6]",10,48\n')
        (d / "l.json").write_text('{"x": 5, "y": 5}')
        fake = d / "solve"
        fake.write_text('#!/bin/sh\nread id rest\nsleep 0.1\n'
                        'printf \'%s\\t[["/",0,0,1],["+",0,0,2]]\\n\' "$id"\n')
        fake.chmod(0o755)
        cmd = [sys.executable, str(ROOT / "workers/parl/worker.py"), "--puzzles", d / "p.csv", "--solver", fake,
               "--lengths", d / "l.json", "--out", d / "o", "--cpus", "2", "--seconds"]
        w = subprocess.Popen([*cmd, "60"], stdout=subprocess.DEVNULL)
        end = time.time() + 20
        while not (d / "o/heartbeat.json").exists() and time.time() < end:
            time.sleep(0.05)
        w.kill()
        w.wait()
        before = json.loads((d / "o/state.json").read_text())
        subprocess.run([*cmd, "1"], check=True, stdout=subprocess.DEVNULL)
        after = json.loads((d / "o/state.json").read_text())
        self.assertEqual((before["resumes"], after["resumes"]), (0, 1))
        self.assertGreater(after["runs"], before["runs"])
        self.assertEqual(after["total"], 4)
        self.assertEqual(len(json.loads((d / "o/improved.json").read_text())), 2)


if __name__ == "__main__":
    unittest.main()
