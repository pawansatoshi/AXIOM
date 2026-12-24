import base64
import importlib.util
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
sys.path[:0] = [str(ROOT), str(ROOT / "workers/parl"), str(ROOT / "workers/parl/lab")]
from engine import gateway, kaggle, quota, registry, store  # noqa: E402
from engine.jobs import Queue  # noqa: E402
import campaign  # noqa: E402
import cloud_cycle  # noqa: E402
import drive  # noqa: E402
import ideas  # noqa: E402
import lab  # noqa: E402
import recombine  # noqa: E402
import research  # noqa: E402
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
        for n in ("solve.cpp", "walk.cpp", "hubs.json"):
            (job / n).write_text("{}")

        def outputs(slug, folder):
            for n, v in (files or {}).items():
                (folder / n).write_text(json.dumps(v))
        with mock.patch.object(cloud_cycle, "JOB", job), \
                mock.patch.object(cloud_cycle, "packages", return_value="me/packages"), \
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
        campaign.write_submission(self.root / "state/best.csv", {"x": self.LONG, "y": [*self.LONG, self.LONG[2]]})
        text, push = self.cycle({"return_value": {"status": "RUNNING"}})
        self.assertIn("notebook is running, saved best 6", text)
        self.assertIsNone(push)
        self.assertEqual(self.saved(), {"x": 3, "y": 3})

    def test_cycle_saves_only_verified_programs_and_continues(self):
        done = {"improved.json": {"x": self.SHORT, "y": [["+", 0, 0, 1]]}, "heartbeat.json": {"seed": 1}}
        text, push = self.cycle({"return_value": {"status": "COMPLETE"}}, done)
        self.assertIn("39600 seconds with seed 2", text)
        self.assertEqual(self.saved(), {"x": 2, "y": 3})
        packed = json.loads(json.loads(push.args[2].split("json.loads(")[1].split(")\n")[0]))
        sent = self.root / "sent.csv.xz"
        sent.write_bytes(base64.b64decode(packed["best.csv.xz"]))
        self.assertEqual(worker.read_submission(sent), {"x": self.SHORT, "y": self.LONG})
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

    def test_packages_notebook_is_made_once_and_is_the_only_one_online(self):
        with mock.patch.multiple(kaggle, is_private=lambda s: True, push=mock.Mock(),
                                 status=mock.Mock(side_effect=[kaggle.NotFound("404")] + [{"status": "COMPLETE"}] * 2)), \
                mock.patch.object(cloud_cycle.time, "sleep"):
            for _ in range(2):
                self.assertEqual(cloud_cycle.packages("me"), "me/santa-2026-offline-packages")
            kaggle.push.assert_called_once()
            self.assertTrue(kaggle.push.call_args.kwargs["internet"])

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

    IDEA = "import math\ndef helpers(start, targets, limit):\n    return [math.isqrt(max(targets)) + 7, start[0]]"

    PLUGIN = "def solve(start, targets, limit):\n    a = start[0]\n    return [('+', a, a), ('*', 2 * a, 2 * a), ('-', a, a)]"

    def test_ideas_run_limited_and_forbidden_code_does_not(self):
        puzzles = {"x": {"start": [3], "targets": [100], "limit": 1000}}
        self.assertEqual(ideas.run("helpers", self.IDEA, puzzles), ({"x": [17, 3]}, None))
        self.assertEqual(ideas.clean([17, 3, 3000, 100], puzzles["x"]), [17])
        for bad in ("import os\n" + self.IDEA, self.IDEA.replace("start[0]", "open('/etc/passwd')"),
                    self.IDEA.replace("start[0]", "start.__class__"), "def helpers(:", "x = 1"):
            self.assertIsNotNone(ideas.problem("helpers", bad))
            self.assertEqual(ideas.run("helpers", bad, puzzles)[0], {})
        self.assertIsNone(ideas.problem("helpers", "from typing import List\n_K = 2\n" + self.IDEA))
        self.assertIsNotNone(ideas.problem("helpers", "import random\n" + self.IDEA.replace("start[0]", "random._os")))
        slow = "def helpers(start, targets, limit):\n    while True: pass"
        self.assertIn("too slow", ideas.run("helpers", slow, puzzles)[1])

    def test_steps_on_values_become_a_valid_program(self):
        puzzle = {"start": [3], "targets": [36], "limit": 1000, "registers": 4}
        steps = [("+", 3, 3), ("*", 3, 3), ("*", 6, 6), ("+", 36, 3)]
        prog = ideas.to_program(puzzle, steps)
        self.assertEqual(worker.replay(puzzle, prog), 2)  # unused steps are dropped
        self.assertEqual(ideas.to_program(puzzle, [("-", 3, 3), *steps]), prog)  # an unusable step costs nothing
        for bad in ([("+", 3, 4)], [("+", 3, 3)], [("/", 3, 0)], [("**", 3, 3)]):
            self.assertIsNone(ideas.to_program(puzzle, bad))

    def test_research_round_compares_specialists_with_a_control(self):
        tasks, providers, engine = {}, [{"id": "cloudflare", "enabled": True}], {}

        def tool(name, repeat=False, **a):
            if name == "provider_list":
                return {"providers": providers, **engine}
            if name == "task_create":
                self.assertEqual(a["input"]["privacy"], "confidential")
                tasks[a["idempotency_key"]] = a["input"]["prompt"]
                return {"id": a["idempotency_key"]}
            broken = "idea-1-1" in a["id"]
            code = self.PLUGIN if "def solve" in tasks[a["id"]] or "solve(start" in tasks[a["id"]] else self.IDEA
            return {"status": "done", "result": "A bug.\n```python\n" + ("def (" if broken else code) + "\n```"}
        state = research.fresh()

        def step():
            return research.step(state, lab.TASKS, ideas.problem)
        with mock.patch.object(gateway, "tool", tool):
            for expected in ("round 1", "4 reviews", "waiting to be measured", "waiting to be measured"):
                self.assertIn(expected, step())
            self.assertEqual(state["ideas"][-1]["role"], "generalist")
            self.assertIn("syntax error", tasks["parl-lab-review-1-1"])
            self.assertEqual({x["status"] for x in state["ideas"]}, {"ready"})
            for x in state["ideas"]:
                x.update(status="tested", result={"gain_percent": 2.5 if x["id"] == "1-2" else 0.0})
            state["ideas"][1]["promoted"] = True
            winner = state["ideas"][1]["role"]
            providers.append({"id": "gemini", "enabled": True})
            self.assertIn("not asking", step())
            engine["privacy_routing"] = True
            self.assertIn("round 2", step())
        self.assertNotIn(state["ideas"][0]["role"], [w["role"] for w in state["waiting"]])  # untried ones go first
        for x in state["ideas"][:]:
            state["ideas"] += [{**x, "role": r["id"], "result": {"gain_percent": 0.0}} for r in research.ROLES
                               if r.get("kinds") and r["id"] not in (winner, "generalist")]
        self.assertEqual(research.specialists(state, 3)[0]["id"], winner)
        self.assertEqual(research.scoreboard(state)["specialists"]["promoted"] > 0, True)

    @unittest.skipUnless(importlib.util.find_spec("ortools"), "needs ortools")
    def test_lab_promotes_only_what_beats_an_ordinary_run(self):
        puzzle = {"start": [2], "targets": [16, 64], "limit": 100, "registers": 8}
        long = [["+", 0, 0, 1], ["+", 1, 1, 2], ["+", 2, 2, 3], ["+", 3, 3, 4], ["+", 4, 4, 5]]
        base = {"length": 5, "programs": [long]}
        parts = {"learn": {"a-1": puzzle}, "held": {"b-1": puzzle}}
        idea = {"kind": "solver", "code": ""}
        good = {"a-1": [("*", 2, 2), ("*", 4, 4), ("*", 4, 16)], "b-1": [("*", 2, 2), ("*", 4, 4), ("*", 4, 16)]}
        got = lab.measure(idea, parts, {"a-1": base, "b-1": base}, None, lambda *_: (good, None))
        self.assertEqual((got["gain_percent"], got["held_percent"]), (40.0, 40.0))
        none = lab.measure(idea, parts, {"a-1": base, "b-1": base}, None, lambda *_: ({"a-1": [("+", 9, 9)]}, "x"))
        self.assertEqual((none["gain_percent"], none["error"]), (0.0, "x"))

    def test_proven_lab_ideas_reach_the_kaggle_run_once(self):
        found = [{"id": "3-1", "role": "architect", "kind": "solver", "note": "n", "code": self.PLUGIN}]
        state = research.load(self.root)
        self.assertEqual((research.adopt(state, found), research.adopt(state, found)), (1, 0))
        self.assertEqual(research.for_run(state)[0]["kind"], "solver")
        research.record(state, {"lab-3-1": {"puzzles": 9, "shorter": 0, "change_percent": 30.0, "saved": 4}})
        self.assertEqual([x["id"] for x in research.for_run(state)], ["lab-3-1"])
        research.record(state, {"lab-3-1": {"puzzles": 9, "shorter": 0, "change_percent": 30.0, "saved": 0}})
        self.assertEqual(research.for_run(state), [])

    def test_relations_and_middles_find_steps_no_program_has(self):
        known = {2, 3, 6, 9, 12}
        self.assertIn(("*", 3, 3, 9), recombine.relations(9, known))
        self.assertEqual(sorted(recombine.relations(6, {3, 12, 18, 6})),
                         [("+", 3, 3, 6), ("-", 18, 12, 6), ("/", 18, 3, 6)])
        for op, a, b, v in recombine.relations(12, known):
            self.assertEqual({"+": a + b, "-": a - b, "*": a * b, "/": a // b}[op], v)
        found = recombine.middles({40, 44}, {2, 3, 40, 44}, 1000, 50, 1)
        self.assertTrue(found and not set(found) & {2, 3, 40, 44})

    def second(self, status, files):
        state = self.root / "state"

        def outputs(slug, folder):
            self.assertEqual(slug, "me/santa-2026-second-worker")
            for n, v in files.items():
                (folder / n).write_text(json.dumps(v))
        with mock.patch.multiple(kaggle, username=lambda: "me", status=mock.Mock(**status), outputs=outputs,
                                 competition_file=lambda c, n: self.PUZZLES.encode()):
            return cloud_cycle.second(state, self.root / "second")

    def test_second_notebook_only_adds_shorter_valid_programs_and_stops_after_failures(self):
        self.cycle({"side_effect": kaggle.NotFound("404")})
        self.assertEqual(self.second({"side_effect": kaggle.NotFound("404")}, {})[0], True)
        self.assertEqual(self.second({"return_value": {"status": "RUNNING"}}, {})[0], False)
        good = {"heartbeat.json": {"at": "t1", "seed": 1001}, "improved.json": {"x": self.SHORT, "y": [["+", 0, 0, 1]]}}
        for _ in range(2):  # a repeat after a rejected save changes nothing
            self.assertEqual(self.second({"return_value": {"status": "COMPLETE"}}, good)[0], True)
        self.assertEqual(self.saved(), {"x": 2, "y": 3})
        self.assertEqual(sum("second" in r for r in cloud_cycle.history(self.root / "state")), 1)
        for n in range(3):
            for f in (self.root / "second").glob("*.json"):
                f.unlink()
            go, _ = self.second({"return_value": {"status": "ERROR"}}, {})
            self.assertEqual(go, n < 2)

    def test_walk_shortens_a_program_and_respects_the_rules(self):
        walk = self.root / "walk"
        subprocess.run(["g++", "-O2", "-w", "-o", walk, ROOT / "workers/parl/job/walk.cpp"], check=True)
        puzzle = {"start": [2, 3], "targets": [30, 35, 42], "limit": 50, "registers": 5}
        prog = [["+", 0, 1, 2], ["*", 0, 1, 3], ["*", 2, 3, 4], ["+", 4, 2, 4], ["+", 3, 0, 2], ["-", 2, 1, 2],
                ["+", 2, 0, 2], ["*", 2, 3, 2]]
        values = [s[3] for s in recombine.trace(puzzle, prog)]
        self.assertEqual(worker.replay(puzzle, prog), 8)
        text = " ".join(map(str, ["x", 50, 5, len(prog), 2, 2, 3, 3, 30, 35, 42, len(values), *values])) + "\n"
        out = subprocess.run([walk, "0.3", "1"], input=text, capture_output=True, text=True, check=True).stdout
        name, cell = out.split("\t")
        self.assertEqual(name, "x")
        self.assertLessEqual(worker.replay(puzzle, json.loads(cell)), 6)

    def test_quota_estimate_rounds_every_run_up(self):
        run = {"run_started_at": "2026-12-23T10:00:00Z", "updated_at": "2026-12-23T10:01:10Z"}
        self.assertEqual(quota.estimate([run] * 3), 8)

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
                new = a["idempotency_key"] not in tasks
                if new:
                    tasks[a["idempotency_key"]] = tasks["t"] = []
                    return {"id": "t"}
                return {"id": a["idempotency_key"], "status": "done"}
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
            for n in ("best.csv", "history.jsonl"):
                self.assertEqual((self.root / "new" / n).read_bytes(), (state / n).read_bytes())
            first = (state / "history.jsonl").read_text()
            (state / "history.jsonl").write_text('{"run": 2}\n')
            self.assertIn("read them back", drive.backup(state))
            (state / "history.jsonl").write_text(first)
            self.assertIn("saved earlier", drive.backup(state), "the state went back to one saved before")
            drive.restore(self.root / "back")
            self.assertEqual((self.root / "back" / "history.jsonl").read_text(), first)
            for points in tasks.values():
                for point in points:
                    point["state"]["archive"] = base64.b64encode(b"other").decode()
            with self.assertRaises(SystemExit):
                drive.restore(self.root / "new2")

    def test_schedule_fits_the_registers_and_replays(self):
        puzzle = {"start": [2, 3], "targets": [30, 7], "limit": 100, "registers": 4}
        steps = {s[3]: s for s in [("+", 2, 3, 5), ("*", 2, 3, 6), ("*", 5, 6, 30), ("+", 5, 2, 7)]}
        self.assertEqual(worker.replay(puzzle, recombine.schedule(puzzle, steps)), 4)
        self.assertIsNone(recombine.schedule({**puzzle, "registers": 2}, steps))

    @unittest.skipUnless(importlib.util.find_spec("ortools"), "needs ortools")
    def test_recombine_finds_the_shorter_mix(self):
        puzzle = {"start": [2], "targets": [16, 64], "limit": 100, "registers": 8}
        one = [["*", 0, 0, 1], ["*", 1, 1, 2], ["+", 2, 2, 3], ["+", 3, 3, 4]]
        two = [["+", 0, 0, 1], ["+", 1, 1, 2], ["+", 2, 2, 3], ["*", 1, 3, 4]]
        self.assertEqual(worker.replay(puzzle, recombine.recombine(puzzle, [one, two], 5)), 3)

    def test_worker_resumes_after_kill(self):
        d = self.root / "w"
        d.mkdir()
        (d / "p.csv").write_text(self.PUZZLES)
        campaign.write_submission(d / "b.csv", {"x": self.LONG, "y": self.LONG})
        fake = d / "solve"
        fake.write_text('#!/bin/sh\nread id rest\nsleep 0.1\n'
                        'printf \'%s\\t[["/",0,0,1],["+",0,0,2]]\\n\' "$id"\n')
        fake.chmod(0o755)
        cmd = [sys.executable, str(ROOT / "workers/parl/worker.py"), "--puzzles", d / "p.csv", "--solver", fake,
               "--programs", d / "b.csv", "--out", d / "o", "--cpus", "2", "--seconds"]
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
