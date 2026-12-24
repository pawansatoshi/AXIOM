import csv
import json
import math
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from argparse import Namespace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "workers/parl")]
from frontier import bench, evolve, ledger, portfolio, roles, sandbox, skills  # noqa: E402
import frontier_bench  # noqa: E402
import worker  # noqa: E402


class Roles(unittest.TestCase):
    def test_roles_come_from_the_shared_list(self):
        self.assertEqual(len(roles.ROLES), 31)
        self.assertEqual(len(roles.CHIEFS), 6)
        self.assertEqual(sum(1 for r in roles.ROLES.values() if r["chief"] in roles.CHIEFS), 24)
        self.assertEqual(roles.team({"code"}, deep=False), ["cloud-compute", "verification"])
        t = roles.team({"code", "submission"})
        self.assertEqual((t[0], t[-1]), ("coordinator", "verification"))
        for r in ("security", "compliance", "coding", "engineering", "strategy", "quality"):
            self.assertIn(r, t)
        self.assertEqual(len(t), len(set(t)))
        needed = set(sum(roles.NEEDS.values(), ())) | set(roles.FAST) | set(roles.ALWAYS)
        self.assertTrue(needed <= set(roles.ROLES))
        # every role id the package used before still has a duty
        for old in ("validator", "critic", "executor", "quota", "orchestrator"):
            self.assertTrue(roles.duty(old))

    def test_classify(self):
        self.assertFalse(portfolio.plan("rename a file")["deep"])
        p = portfolio.plan("research a shorter solver search and implement it with tests")
        self.assertTrue(p["deep"])
        self.assertIn("critical-analysis", p["roles"])


class Sandbox(unittest.TestCase):
    def test_runs_and_limits(self):
        if sandbox.isolation()["network"] != "namespace":
            with self.assertRaises(sandbox.SandboxError):
                sandbox.run("print(1)", {})
            self.skipTest("no network namespace on this machine")
        value, rep = sandbox.run("import json,sys\nprint(json.dumps(sum(json.load(sys.stdin))))", [1, 2, 3])
        self.assertEqual(value, 6)
        self.assertEqual(rep["network"], "namespace")
        value, rep = sandbox.run(sandbox.PROBE.replace("print('closed')", "print('\"closed\"')")
                                 .replace("print('open')", "print('\"open\"')"), {})
        self.assertEqual(value, "closed")
        _, rep = sandbox.run("import os\nprint(len(os.environ))", {})
        self.assertTrue(rep["ok"])
        value, _ = sandbox.run("import os\nprint(len(os.environ))", {})
        self.assertLessEqual(value, 2)  # nothing inherited, at most what the interpreter sets itself
        _, rep = sandbox.run("while True: pass", {}, seconds=1)
        self.assertFalse(rep["ok"])
        _, rep = sandbox.run("x = bytearray(1 << 31)\nprint(1)", {}, memory=256 << 20)
        self.assertFalse(rep["ok"])


class Ledger(unittest.TestCase):
    def test_chain_and_promotion(self):
        with tempfile.TemporaryDirectory() as d:
            lg = ledger.Ledger(Path(d) / "l.jsonl", "parl")
            with self.assertRaises(ValueError):
                lg.add("fact", "no source")
            h = lg.add("hypothesis", "evolved settings beat random ones")
            e = lg.add("experiment", "bench", evidence={"run": 1}, supports=h)
            with self.assertRaises(ValueError):
                lg.promote(h, [e], "replay", "use evolved settings")
            e2 = lg.add("experiment", "bench", evidence={"run": 2}, supports=h, verified_by="worker.replay")
            s = lg.promote(h, [e2], "worker.replay", "use evolved settings")
            self.assertEqual([r["n"] for r in lg.current("strategy")], [s])
            lg.retract(s, "did not hold on held-out puzzles")
            self.assertEqual(lg.current("strategy"), [])
            self.assertTrue(lg.verify())
            rows = lg.path.read_text().splitlines()
            rows[1] = rows[1].replace("bench", "edited")
            lg.path.write_text("\n".join(rows) + "\n")
            self.assertFalse(lg.verify())


class Skills(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.catalog = ROOT / "frontier/catalog.json"

    def reg(self):
        return skills.Registry(self.catalog, Path(self.tmp.name) / "state.json")

    def test_catalog_valid_and_starts_proposed(self):
        r = self.reg()
        self.assertGreaterEqual(len(r.skills), 20)
        self.assertEqual(r.counts(), {"proposed": len(r.skills)})

    def test_gates_and_rollback(self):
        r = self.reg()
        sid = "parl.solver-settings-evolution"
        m = dict(r.skills[(sid, "0.1.0")], version="0.2.0")
        r.skills[(sid, "0.2.0")] = m
        all_pass = {k: {"passed": 3, "total": 3} for k in ("unit", "held_out", "adversarial")}
        for v in ("0.1.0", "0.2.0"):
            with self.assertRaises(ValueError):
                r.advance(sid, v, "tested", **all_pass)
            with self.assertRaises(ValueError):
                r.advance(sid, v, "sandboxed", network="none")
            r.advance(sid, v, "sandboxed", network="namespace")
            with self.assertRaises(ValueError):
                r.advance(sid, v, "tested", **{**all_pass, "adversarial": {"passed": 2, "total": 3}})
            r.advance(sid, v, "tested", **all_pass)
            with self.assertRaises(ValueError):
                r.advance(sid, v, "reviewed", reviewer="axiom")
            r.advance(sid, v, "reviewed", reviewer="critic")
            with self.assertRaises(ValueError):
                r.advance(sid, v, "promoted", benchmark={"equal_budget": True, "run": 1, "gain": 0})
            r.advance(sid, v, "promoted", benchmark={"equal_budget": True, "run": 1, "gain": 5})
        self.assertEqual(r.stage(sid, "0.1.0"), "superseded")
        for _ in range(10):
            r.record(sid, "0.2.0", ok=False)
        self.assertEqual(r.monitor(), [(sid, "0.2.0", "0.1.0")])
        self.assertEqual(r.stage(sid, "0.1.0"), "promoted")
        self.assertEqual(r.find("shortest arithmetic program search for santa")[0]["id"], sid)
        r.save()
        self.assertEqual(self.reg().stage(sid, "0.2.0"), "retired")

    def test_rejects_unsafe_manifest(self):
        bad = dict(self.reg().skills[("math.number-theory", "0.1.0")], permissions={"secrets": True})
        self.assertIn("secrets", skills.check(bad))


class Sphere:
    """Minimise sum((x - 3)^2) over integers, a known optimum to test the search."""
    def random(self, rng):
        return {"x": rng.randint(-20, 20), "y": rng.randint(-20, 20)}

    def mutate(self, g, rng):
        k = rng.choice("xy")
        return {**g, k: g[k] + rng.choice([-2, -1, 1, 2])}

    def cross(self, a, b, rng):
        return {"x": a["x"], "y": b["y"]}

    def describe(self, g):
        return [g["x"] > 0, g["y"] > 0]


class Evolve(unittest.TestCase):
    def test_finds_optimum_beats_random_and_resumes(self):
        f = lambda g: (g["x"] - 3) ** 2 + (g["y"] - 3) ** 2  # noqa: E731
        s = evolve.Search(Sphere(), seed=3)
        for _ in range(300):
            g = s.ask("a")
            s.tell("a", g, [f(g)])
        self.assertEqual(s.best("a")["mean"][0], 0)
        rng, rand = random.Random(3), Sphere()
        self.assertGreater(min(f(rand.random(rng)) for _ in range(300)), -1)
        again = evolve.Search(Sphere(), seed=4, state=json.loads(json.dumps(s.state())))
        self.assertEqual(again.best("a"), s.best("a"))
        self.assertTrue(evolve.dominates([1, 1], [1, 2]))
        self.assertFalse(evolve.dominates([1, 3], [2, 1]))


class Bench(unittest.TestCase):
    def test_compare_counts_failures(self):
        res = {f"t{i}": {"a": {"score": 10, "valid": True, "cost": 1, "seconds": 1},
                         "b": {"score": 9, "valid": True, "cost": 1, "seconds": 1}} for i in range(8)}
        res["t8"] = {"a": {"score": 10, "valid": True, "cost": 1, "seconds": 1},
                     "b": {"score": math.inf, "valid": False, "cost": 1, "seconds": 1}}
        c = bench.compare(res, "a", "b")
        self.assertEqual((c["candidate_better"], c["candidate_worse"]), (8, 1))
        self.assertEqual(c["total_gain"], 8)
        self.assertLess(c["sign_p"], 0.05)
        self.assertEqual(bench.sign_test(0, 0), 1.0)

    def test_run_interleaves_and_catches(self):
        order = []
        def arm(name):
            def f(task, budget, seed):
                order.append(name)
                if task == 1 and name == "b":
                    raise RuntimeError("boom")
                return {"score": task, "valid": True, "cost": budget}
            return f
        r = bench.run([0, 1], {"a": arm("a"), "b": arm("b")}, budget=2)
        self.assertEqual(order, ["a", "b", "b", "a"])
        self.assertFalse(r[1]["b"]["valid"])


class Dag(unittest.TestCase):
    def test_parallel_dependencies_failures_budget(self):
        steps = {"a": {"after": [], "run": lambda i: (1, 1)}, "b": {"after": [], "run": lambda i: (2, 1)},
                 "c": {"after": ["a", "b"], "run": lambda i: (i["a"] + i["b"], 1)},
                 "d": {"after": [], "run": lambda i: 1 / 0}, "e": {"after": ["d"], "run": lambda i: (0, 1)}}
        out, done, failed = portfolio.run_dag(steps, portfolio.Budget(10, 60))
        self.assertEqual(out["c"], 3)
        self.assertEqual(failed, ["d", "e"])
        out, done, _ = portfolio.run_dag(steps, portfolio.Budget(1.5, 60))
        self.assertNotIn("c", done)
        with self.assertRaises(ValueError):
            portfolio.run_dag({"x": {"after": ["y"], "run": None}, "y": {"after": ["x"], "run": None}},
                              portfolio.Budget(1, 1))

    def test_router_learns_and_best_of_stops(self):
        r, rng = portfolio.Router(), random.Random(1)
        for _ in range(200):
            m = r.choose("k", ["good", "bad"])
            r.tell("k", m, quality=1 if (m == "good" and rng.random() < 0.8) or rng.random() < 0.2 else 0, cost=1)
        self.assertGreater(r.s["k"]["good"]["n"], 3 * r.s["k"]["bad"]["n"])
        cands = iter([("m", lambda: (5, 1)), ("m", lambda: (9, 1)), ("m", lambda: (9, 1)), ("m", lambda: (9, 1)),
                      ("m", lambda: (1, 1))])
        best, tried = portfolio.best_of(cands, lambda v: v, portfolio.Budget(100, 60), patience=3)
        self.assertEqual(best[0], 5)
        self.assertEqual(len(tried), 4)


def synthetic(folder, n=6, seed=5):
    """Invented puzzles of the known shape, so no competition data is needed in tests."""
    rng = random.Random(seed)
    rows = []
    for k in range(n):
        bases = [rng.randrange(1 << 17, 1 << 20) for _ in range(3)]
        targets = set()
        while len(targets) < 10:
            a, b = rng.sample(bases, 2)
            targets.add(rng.randint(1, 5) * (a * b + rng.randint(-9, 9)) + rng.randint(-9, 9))
        rows.append({"id": f"syn_{k}", "starting_values": "[1,2,3,5]", "targets": json.dumps(sorted(targets)),
                     "value_limit": str(1 << 62), "registers": "48"})
    with open(folder / "p.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    return worker.load(folder / "p.csv")


@unittest.skipUnless(shutil.which("g++"), "needs g++")
class Parl(unittest.TestCase):
    def test_bench_end_to_end_on_synthetic_puzzles(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            P = synthetic(d)
            subprocess.run(["g++", "-O2", "-o", d / "solve", ROOT / "workers/parl/job/solve.cpp"], check=True)
            progs = {}
            for i, p in P.items():  # a deliberately long reference: every start value doubled, then the targets
                line = " ".join(map(str, [i, p["limit"], 4, *p["start"], len(p["targets"]), *p["targets"]]))
                out = subprocess.run([d / "solve", "1"], input=line + "\n", capture_output=True, text=True,
                                     check=True).stdout
                progs[i] = [["+", 0, 0, 47]] * 3 + json.loads(out.split("\t")[1])
                worker.replay(p, progs[i])
            with open(d / "best.csv", "w", newline="") as f:
                w = csv.writer(f, lineterminator="\n")
                w.writerow(["id", "program"])
                w.writerows([i, json.dumps(v)] for i, v in sorted(progs.items()))
            a = Namespace(puzzles=d / "p.csv", solver=str(d / "solve"), programs=d / "best.csv", hubs=None,
                          out=d / "out", panel=4, heldout=2, seconds=1.5, cpus=2, seed=1)
            t = time.time()
            rep = frontier_bench.Bench(a).run()
            self.assertLess(time.time() - t, 60)
            for phase in ("online", "held_out"):
                c = rep[phase]["compare"]
                self.assertEqual(c["tasks"], len(rep["puzzles"][phase]))
                for r in rep[phase]["results"].values():
                    self.assertEqual(set(r), {"baseline", "evolved"})
                    # equal budget: neither arm may use more than its share plus one run's overshoot
                    for x in r.values():
                        self.assertLessEqual(x["seconds"], a.seconds + 6)
            self.assertGreater(rep["evaluations"], 0)
            improved = json.loads((d / "out/improved.json").read_text())
            self.assertTrue(improved)  # the padded references are beaten
            for i, prog in improved.items():
                self.assertLess(worker.replay(P[i], prog), len(progs[i]))
            self.assertEqual(json.loads((d / "out/bench.json").read_text())["seed"], 1)

    def test_bench_bundle_imports(self):
        """Benchmark 3 died on Kaggle because ideas.py gained a file the bundle lacked. Import from the bundle alone."""
        import cloud_cycle
        with tempfile.TemporaryDirectory() as d:
            for name, data in cloud_cycle.bench_files().items():
                (Path(d) / name).parent.mkdir(parents=True, exist_ok=True)
                (Path(d) / name).write_bytes(data)
            r = subprocess.run([sys.executable, "-I", "frontier_bench.py", "--help"], cwd=d, capture_output=True,
                               text=True, env={})
            self.assertEqual(r.returncode, 0, r.stderr)

    def test_genome_env(self):
        g = frontier_bench.Settings().random(random.Random(1))
        env = frontier_bench.env_of({**g, "HH": True, "E5": False, "SD": 0, "NOQ": True})
        self.assertIn("HHMIN", env)
        self.assertNotIn("E5", env)
        self.assertEqual(env["NOQ"], "1")
        self.assertTrue(all(isinstance(v, str) for v in env.values()))


if __name__ == "__main__":
    unittest.main()
