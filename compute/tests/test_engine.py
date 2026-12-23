import base64
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "workers/parl")]
from engine import gateway, kaggle, registry, store  # noqa: E402
from engine.jobs import Queue  # noqa: E402
import campaign  # noqa: E402
import cloud_cycle  # noqa: E402
import drive  # noqa: E402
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

    PUZZLES = ('id,starting_values,targets,value_limit,registers\n'
               'x,[3],"[1, 6]",10,48\ny,[3],"[1, 6]",10,48\n')
    SHORT = [["/", 0, 0, 1], ["+", 0, 0, 2]]
    LONG = [*SHORT, ["+", 0, 0, 3]]

    def cycle(self, status, files=None, restart=False, private=True):
        """Collect, then launch if told to, with stand-ins for Kaggle. Returns the message and the pushed notebook."""
        job, state = self.root / "job", self.root / "state"
        for d in (job, state):
            d.mkdir(exist_ok=True)
        campaign.write_submission(job / "best.csv", {"x": self.LONG, "y": self.LONG})
        for n in ("solve.cpp", "hubs.json"):
            (job / n).write_text("{}")

        def outputs(slug, folder):
            for n, v in (files or {}).items():
                (folder / n).write_text(json.dumps(v))
        with mock.patch.object(cloud_cycle, "JOB", job), \
                mock.patch.multiple(kaggle, username=lambda: "me", status=mock.Mock(**status), outputs=outputs,
                                    competition_file=lambda c, n: self.PUZZLES.encode(),
                                    is_private=lambda s: private, push=mock.Mock(return_value={"version": 2})):
            go, text = cloud_cycle.collect(state, self.root / "results", restart)
            if go:
                text = cloud_cycle.launch(state, 39600)
            return text, kaggle.push.call_args

    def saved(self):
        return {i: len(p) for i, p in campaign.read_submission(self.root / "state/best.csv").items()}

    def test_cycle_starts_with_a_trial_and_leaves_running_jobs_alone(self):
        text, push = self.cycle({"side_effect": kaggle.NotFound("404")})
        self.assertIn("300 seconds", text)
        self.assertEqual(push.args[4], ["santa-2026"])
        self.assertEqual(self.saved(), {"x": 3, "y": 3})
        for s in ({}, {"status": "RUNNING"}, {"status": "CANCEL_ACKNOWLEDGED"}):
            self.assertIsNone(self.cycle({"return_value": s})[1])

    def test_cycle_saves_only_verified_programs_and_continues(self):
        done = {"improved.json": {"x": self.SHORT, "y": [["+", 0, 0, 1]]}, "heartbeat.json": {"seed": 1}}
        text, push = self.cycle({"return_value": {"status": "COMPLETE"}}, done)
        self.assertIn("39600 seconds with seed 2", text)
        self.assertEqual(self.saved(), {"x": 2, "y": 3})
        packed = json.loads(json.loads(push.args[2].split("json.loads(")[1].split(")\n")[0]))
        self.assertEqual(json.loads(base64.b64decode(packed["lengths.json"])), {"x": 2, "y": 3})
        last = cloud_cycle.history(self.root / "state")[-1]
        self.assertEqual((last["wins"], last["invalid"], last["total"], last["ok"]), (1, 1, 5, True))
        self.cycle({"return_value": {"status": "COMPLETE"}}, {"improved.json": {}, "heartbeat.json": {"seed": 2}})
        self.assertEqual(self.saved(), {"x": 2, "y": 3})

    def test_cycle_retries_failures_then_stops_until_restarted(self):
        failed = {"return_value": {"status": "ERROR"}}
        for _ in range(3):
            self.assertIsNotNone(self.cycle(failed)[1])
        with self.assertRaises(SystemExit):
            self.cycle(failed)
        self.assertIsNotNone(self.cycle(failed, restart=True)[1])

    def test_cycle_stops_if_the_notebook_is_public(self):
        with self.assertRaises(SystemExit):
            self.cycle({"side_effect": kaggle.NotFound("404")}, private=False)

    def test_status_tells_missing_from_forbidden(self):
        for mine, error in (([], kaggle.NotFound), ([{"ref": "me/job"}], kaggle.Denied)):
            with mock.patch.object(kaggle, "call", side_effect=[kaggle.Denied("403"), {"kernels": mine}]):
                with self.assertRaises(error):
                    kaggle.status("me/job")

    def test_unexplained_403_is_retried_but_a_real_denial_is_not(self):
        def answers(*bodies):
            errors = [urllib.error.HTTPError("u", 403, "", {}, io.BytesIO(b)) for b in bodies]
            opener = mock.Mock(open=mock.Mock(side_effect=[*errors, io.BytesIO(b"{}")]))
            with mock.patch.object(kaggle.urllib.request, "build_opener", return_value=opener), \
                    mock.patch.object(kaggle.time, "sleep"):
                return kaggle.post("https://api.kaggle.com/x", "x", {})
        self.assertEqual(answers(b"", b""), {})
        for bodies in ([b"Permission denied"], [b""] * 4):
            with self.assertRaises(kaggle.Denied):
                answers(*bodies)

    def test_redirects_do_not_carry_the_key(self):
        req = urllib.request.Request("https://api.kaggle.com/x", b"{}", {"Authorization": "Bearer k"})
        new = kaggle.KeepKeyHome().redirect_request(req, None, 302, "", {}, "https://storage.googleapis.com/y")
        self.assertFalse(new.has_header("Authorization"))

    def test_drive_backup_restores_and_detects_damage(self):
        state, memory, tasks = self.root / "state", {}, {}
        state.mkdir()
        campaign.write_submission(state / "best.csv", {"x": self.SHORT, "y": self.LONG})
        (state / "history.jsonl").write_text('{"run": 1}\n')

        def tool(name, repeat=False, **a):
            if name == "memory_save":
                memory[a["key"]] = a["value"]
            elif name == "memory_read":
                if a["key"] not in memory:
                    raise gateway.GatewayError("not_found", "")
                return {"value": memory[a["key"]]}
            elif name == "task_create":
                tasks["t"] = []
                return {"id": "t"}
            elif name == "task_claim":
                return {"lease": "l"}
            elif name == "task_checkpoint":
                tasks[a["id"]].append({"state": a["state"]})
            elif name == "task_get":
                return {"checkpoints": tasks[a["id"]]}
        with mock.patch.object(gateway, "tool", tool), \
                mock.patch.object(kaggle, "competition_file", lambda c, n: self.PUZZLES.encode()):
            self.assertIn("read them back", drive.backup(state))
            self.assertIn("unchanged", drive.backup(state))
            self.assertIn("total 5", drive.restore(self.root / "new"))
            for n in drive.STATE_FILES:
                self.assertEqual((self.root / "new" / n).read_bytes(), (state / n).read_bytes())
            tasks["t"][-1]["state"]["archive"] = base64.b64encode(b"other").decode()
            with self.assertRaises(SystemExit):
                drive.restore(self.root / "new2")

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
