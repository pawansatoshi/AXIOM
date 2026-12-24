import contextlib
import io
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "optkit"), str(ROOT / "workers" / "frontieror"), str(ROOT / "workers" / "frontieror" / "team")]
import api  # noqa: E402
import bench  # noqa: E402
import ledger  # noqa: E402
import optkit  # noqa: E402
import team  # noqa: E402
from engine import backup  # noqa: E402

CHECKER = """import argparse, json
a = argparse.ArgumentParser()
for x in ("--instance_path", "--solution_path", "--result_path"): a.add_argument(x)
a = a.parse_args()
d, s = json.load(open(a.instance_path)), json.load(open(a.solution_path))
w = sum(d["w"][i] for i in s["chosen"])
ok = w <= d["cap"] and sum(d["v"][i] for i in s["chosen"]) == s["objective_value"]
json.dump({"feasible": ok, "violations": [] if ok else ["too heavy"]}, open(a.result_path, "w"))
"""
GOOD = """def work(d, report, deadline):
    left, chosen = d["cap"], []
    for i in sorted(range(len(d["w"])), key=lambda i: -d["v"][i] / d["w"][i]):
        if d["w"][i] <= left:
            left -= d["w"][i]
            chosen.append(i)
            report(sum(d["v"][j] for j in chosen), {"objective_value": sum(d["v"][j] for j in chosen), "chosen": list(chosen)})
"""
POOR = """def work(d, report, deadline):
    i = min(range(len(d["w"])), key=d["w"].__getitem__)
    report(d["v"][i], {"objective_value": d["v"][i], "chosen": [i]})
"""
LIAR = """def work(d, report, deadline):
    n = len(d["w"])
    report(sum(d["v"]), {"objective_value": sum(d["v"]), "chosen": list(range(n))})
"""
MAKE = """def make(seed, size):
    return {"w": [2 + seed, 3, 4], "v": [3, 5, 9], "cap": 7}
"""


def quiet(f, *a, **k):
    with contextlib.redirect_stderr(io.StringIO()):
        return f(*a, **k)


class Kit(unittest.TestCase):
    def race(self, *workers, seconds=1.0, **k):
        t = time.time()
        got = quiet(optkit.race, workers, {}, "min", t + seconds, **k)
        self.assertLess(time.time() - t, seconds + 1)
        return got

    def test_the_best_report_wins_although_others_crash_or_hang(self):
        def crash(d, report, deadline):
            report(3, "c")
            raise ValueError("planned")

        def hang(d, report, deadline):
            report(2, "h")
            time.sleep(60)
        self.assertEqual(self.race(crash, hang), (2, "h"))
        self.assertIsNone(self.race(lambda *a: None))

    def test_a_proven_result_ends_the_race(self):
        def sure(d, report, deadline):
            report(1, "s", final=True)
            time.sleep(60)
        t = time.time()
        self.assertEqual(self.race(sure, seconds=20), (1, "s"))
        self.assertLess(time.time() - t, 5)

    def test_large_states_cross_without_a_deadlock(self):
        def chatty(first):
            def f(d, report, deadline):
                n = first
                while time.time() < deadline:
                    n -= 1
                    report(n, "x" * 200_000, state="y" * 400_000)
                    other = report.news()
                    if other:
                        n = min(n, other[0])
            return f
        got = self.race(chatty(10**6), chatty(10**6 + 1), seconds=2)
        self.assertLess(got[0], 10**6 - 50)

    def test_workers_get_each_others_state_once(self):
        def giver(d, report, deadline):
            report(5, "g", state="from giver")
            time.sleep(60)

        def taker(d, report, deadline):
            seen = []
            while time.time() < deadline - 0.4:
                n = report.news()
                if n:
                    seen.append(n)
                time.sleep(0.02)
            report(1, seen)
        self.assertEqual(self.race(giver, taker, seconds=1.5)[1], [(5, "from giver")])


class Fake:
    """Runs solver folders directly instead of in the container."""
    def __init__(self, problem):
        self.problem, self.runs = problem, 0

    def __call__(self, what, arg, limit):
        if limit is None:
            space = {}
            exec(Path(what).read_text(), space)
            return json.dumps(space["make"](arg, 0.6))
        self.runs += 1
        with tempfile.TemporaryDirectory() as tmp:
            r = subprocess.run([sys.executable, "solve.py", "--instance", str(arg), "--output", f"{tmp}/s.json", "--time-limit", str(limit)],
                               cwd=what, capture_output=True, text=True, timeout=limit + 5)
            out = {"feasible": False, "objective": None, "seconds": 0.1, "error": None, "log": r.stderr}
            if r.returncode:
                return {**out, "error": f"exit code {r.returncode}"}
            subprocess.run([sys.executable, self.problem / "checker" / "feasibility_check.py", "--instance_path", str(arg), "--solution_path",
                            f"{tmp}/s.json", "--result_path", f"{tmp}/r.json"], check=True)
            check = json.loads(Path(tmp, "r.json").read_text())
            return {**out, "feasible": check["feasible"], "objective": json.loads(Path(tmp, "s.json").read_text())["objective_value"],
                    "error": None if check["feasible"] else "infeasible"}


class TeamWork(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / "data" / "bag"
        (self.folder / "instances").mkdir(parents=True)
        (self.folder / "checker").mkdir()
        (self.folder / "checker" / "feasibility_check.py").write_text(CHECKER)
        (self.folder / "problem.json").write_text(json.dumps({"name": "Bag", "objective": "maximize", "description": "Fill a bag.",
                                                              "instance_schema": "{}", "solution_schema": "{}"}))
        (self.folder / "limits.json").write_text('{"tiny": 6}')
        (self.folder / "instances" / "tiny.json").write_text('{"w": [5, 4, 3], "v": [6, 5, 4], "cap": 7}')
        self.fake = Fake(self.folder)

    def team(self, **k):
        return team.Team(team.Problem(self.folder), team.Desk(self.root / "state", "bag"), self.fake, log=lambda *_: None, **k)

    def work(self, answers, **k):
        """Play the model: answer whatever is asked until the team is done."""
        for _ in range(20):
            try:
                return quiet(self.team(**k).work)
            except team.Pending:
                for q in (self.root / "state" / "bag" / "ask").glob("*.md"):
                    a = q.with_name(q.stem + ".answer.md")
                    if not q.name.endswith(".answer.md") and not a.exists():
                        self.assertNotIn('"cap": 7', q.read_text(), "no instance data in prompts")
                        a.write_text(next(v for n, v in answers.items() if q.name.startswith(n)))
        self.fail("never finished")

    def test_from_statement_to_a_working_solver_and_again_from_memory(self):
        def block(code):
            return f"Here it is.\n```python\n{code}```\n"
        answers = {"analyst": 'Sure: {"kind": "knapsack", "facts": ["one row"], "specialists": ["searcher", "modeller", "planner"]}',
                   "tester": block(MAKE), "searcher-0": block("def work(:\n"), "searcher-1": block(POOR), "modeller": block(LIAR),
                   "planner": "I cannot do it.", "critic-0": block(GOOD), "critic": block(POOR)}
        got = self.work(answers)
        self.assertEqual((got["kind"], got["works"], got["winner"]), ("knapsack", True, "searcher+1"))
        self.assertEqual(got["results"]["searcher+1"]["tiny"], 9)
        self.assertEqual(len(got["results"]["searcher+1"]), 5, "the public instance, two for learning and two for judging")
        before = self.fake.runs
        self.assertEqual(self.work({}), got)
        self.assertEqual(self.fake.runs, before, "a second run measures nothing again")

    def test_a_worker_that_lies_does_not_spoil_the_race(self):
        t = self.team()
        got = quiet(t.measure, {"liar": LIAR, "good": GOOD})["tiny"]
        self.assertEqual((got["feasible"], got["objective"]), (True, 9))

    def test_what_we_have_stays_unless_something_is_better(self):
        t = self.team()
        have = t.folder({"good": GOOD})
        t.incumbent = have
        got = quiet(t.choose, {"poor": POOR})
        self.assertEqual(got["winner"], "incumbent")

    def test_scores_follow_the_challenge(self):
        t = self.team()

        def r(v):
            return {"a": {"feasible": v is not None, "objective": v}}
        self.assertEqual(t.scores({"x": r(10), "y": r(5), "z": r(None)}), {"x": 1.0, "y": 0.5, "z": 0.0})
        t.p.sense = "min"
        self.assertEqual(t.scores({"x": r(10), "y": r(5)}), {"x": 0.5, "y": 1.0})


class Pack(unittest.TestCase):
    def test_every_solver_stands_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            done = bench.pack(ROOT / "workers" / "frontieror" / "solvers", tmp)
            self.assertEqual(len(done), 8)
            for slug in done:
                self.assertTrue((Path(tmp) / slug / "optkit.py").exists() or "optkit" not in (Path(tmp) / slug / "solve.py").read_text())
            self.assertLess(len(bench.archive(tmp)), 1_000_000)


class Api(unittest.TestCase):
    def test_a_submission_is_never_sent_twice_and_the_token_is_never_shown(self):
        sent = []

        def fail(req, timeout):
            sent.append(req)
            raise api.urllib.error.HTTPError(req.full_url, 503, "busy", {}, io.BytesIO(b'{"error": "busy"}'))
        with mock.patch.object(api, "_open", fail), mock.patch.dict(api.os.environ, {"FRONTIEROR_TOKEN": "hush"}), \
                mock.patch.object(api.time, "sleep"):
            with self.assertRaises(api.ApiError) as e:
                api.call("/main/submissions", b"x")
            self.assertEqual(len(sent), 1)
            self.assertNotIn("hush", str(e.exception))

    def test_nothing_is_submitted_without_the_owner(self):
        with mock.patch.object(api, "_open", side_effect=AssertionError("no request may be made")), \
                mock.patch.dict(api.os.environ, {"FRONTIEROR_TOKEN": "hush"}):
            api.os.environ.pop("FRONTIEROR_AUTHORIZED", None)
            with self.assertRaisesRegex(api.ApiError, "not authorized"):
                api.submit("anything")

    def test_a_submission_needs_every_problem(self):
        sent = {}

        def answer(path, body=None, kind="", tries=4):
            if body:
                sent["body"] = body
                return b'{"id": "7"}'
            return json.dumps([{"slug": "bag"}] if path == "/problems" else {"submissions_left_today": 1}).encode()
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(api, "call", answer), \
                mock.patch.dict(api.os.environ, {"FRONTIEROR_AUTHORIZED": "yes"}):
            with self.assertRaisesRegex(api.ApiError, "missing"):
                api.submit(tmp)
            (Path(tmp) / "bag").mkdir()
            (Path(tmp) / "bag" / "solve.py").write_text("print(1)")
            self.assertEqual(api.submit(tmp)["id"], "7")
        self.assertIn(b"python-3.14", sent["body"])
        self.assertIn(b"bag/solve.py", sent["body"])


class Ledger(unittest.TestCase):
    def test_the_best_version_of_every_solver_is_kept(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp, scores = Path(tmp), {"1": {"a": 1.0, "b": 0.5}, "2": {"a": 0.9, "b": 0.7}}
            for n, x in scores.items():
                for slug in x:
                    (tmp / "alg" / slug).mkdir(parents=True, exist_ok=True)
                    (tmp / "alg" / slug / "solve.py").write_text(f"version {n}")
                with mock.patch.object(api, "submit", return_value={"id": n}):
                    ledger.submit(tmp / "state", tmp / "alg", "test")

            def result(n):
                return {"status": "completed", "score": 1, "problems": [{"slug": s, "score": v, "instances": []} for s, v in scores[n].items()]}
            with mock.patch.object(api, "result", result):
                ledger.update(tmp / "state")
            for slug, n in (("a", "1"), ("b", "2")):
                self.assertEqual(ledger.restore(tmp / "state", slug, tmp / "out"), n)
                self.assertEqual((tmp / "out" / slug / "solve.py").read_text(), f"version {n}")


class Clean(unittest.TestCase):
    def test_extra_columns_and_legs_are_ignored(self):
        text = (Path(bench.__file__).parent / "solvers/hoffman1993/solve.py").read_text()
        body = "def clean" + text.split("def clean", 1)[1].split("\n\n\n", 1)[0]
        space = {}
        exec(body, space)
        d = {"dimensions": {"num_rows": 2, "num_cols": 2}, "cost_vector": [1, 2, 3], "has_base_constraints": True,
             "constraint_matrix_A": {"columns": [[0, 5], [1, 1], [0, 1]]},
             "base_constraints": {"D_matrix": {"rows": [[1, 1, 1]]}}}
        d = space["clean"](d)
        self.assertEqual(d["constraint_matrix_A"]["columns"], [[0], [1]])
        self.assertEqual(d["cost_vector"], [1, 2])
        self.assertEqual(d["base_constraints"]["D_matrix"]["rows"], [[1, 1]])


class Backup(unittest.TestCase):
    def test_what_is_saved_comes_back(self):
        memory, tasks = {}, {}

        def tool(name, repeat=False, **a):
            if name == "memory_read":
                if a["key"] not in memory:
                    raise backup.gateway.GatewayError("not_found", "")
                return {"value": memory[a["key"]]}
            if name == "memory_save":
                memory[a["key"]] = a["value"]
            if name == "task_create":
                tasks["t"] = []
                return {"id": "t"}
            if name == "task_checkpoint":
                tasks["t"].append({"state": a["state"]})
            return {"lease": "l"} if name == "task_claim" else {"checkpoints": tasks["t"]}
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(backup.gateway, "tool", tool):
            a, b = Path(tmp, "a"), Path(tmp, "b")
            (a / "x").mkdir(parents=True)
            (a / "x" / "f.json").write_text("{}")
            self.assertIn("read them back", backup.save("demo", a))
            self.assertIn("unchanged", backup.save("demo", a))
            backup.restore("demo", b)
            self.assertEqual((b / "x" / "f.json").read_text(), "{}")


if __name__ == "__main__":
    unittest.main()
