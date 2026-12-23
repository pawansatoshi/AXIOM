"""PARL benchmark of AXIOM's evolutionary solver search against the current worker, at an equal CPU budget.

Both arms run the same compiled solver on the same puzzles with the same budget in seconds per puzzle, interleaved
on the same cores. They differ only in how they choose solver settings:
  baseline   worker.setting(): the random settings the background worker uses today
  evolved    frontier.evolve.Search: one island per puzzle cluster, learning from its own verified results,
             over the full set of solver options, including ones the worker never sets
Every program is replayed with worker.replay before it counts. An invalid program counts as no result.

Phase 1 (online) learns on one stratified panel. Phase 2 (held out) freezes what was learned and compares both arms
again on puzzles the evolved arm has never seen. Programs shorter than the given best are saved to improved.json.

Usage: frontier_bench.py --puzzles P.csv --solver ./solve --programs best.csv[.xz] --out DIR
                         [--hubs hubs.json] [--panel 40] [--heldout 20] [--seconds 60] [--cpus 4] [--seed 1]
"""
import argparse
import json
import math
import os
import random
import subprocess
import sys
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1])]
import ideas  # noqa: E402
import worker  # noqa: E402
from frontier import bench, evolve  # noqa: E402

FRESH_SHARE = 0.3
BK = ["8,4,2,1", "12,5,2,1", "16,6,3,1", "6,3,2,1", "24,8,3,1"]


class Settings:
    """The solver's options as a genome. Every option is read by solve.cpp from its environment."""

    def random(self, rng):
        return {"HH": rng.random() < 0.7, "HHMIN": round(rng.uniform(2.5, 6), 2), "HHD": rng.randint(0, 3),
                "BK": rng.choice(BK), "BC": rng.choice([0, 6, 10, 14, 17, 20, 24]),
                "KA": round(rng.uniform(1.2, 4), 2), "KB": round(rng.uniform(0.08, 0.45), 3),
                "NZ": rng.choice([0, 0, 0.3, 0.6, 1.0, 1.5]), "E5": rng.random() < 0.15, "E5D": rng.randint(0, 2),
                "SD": rng.choice([0, 0, 8, 12, 16, 20]), "SCAP": rng.choice([32, 64, 128]),
                "NOQ": rng.random() < 0.1, "QMIN": rng.choice([16, 64, 256]), "KT": rng.random() < 0.3,
                "KH": rng.random() < 0.3, "KHP": rng.random() < 0.15, "HUB": rng.random() < 0.8}

    def mutate(self, g, rng):
        g, fresh = dict(g), self.random(rng)
        for k in rng.sample(sorted(g), rng.choice([1, 1, 2, 3])):
            if isinstance(g[k], float) and rng.random() < 0.6:
                g[k] = round(g[k] * rng.uniform(0.8, 1.25), 3)
            else:
                g[k] = fresh[k]
        return g

    def cross(self, a, b, rng):
        return {k: (a if rng.random() < 0.5 else b)[k] for k in a}

    def describe(self, g):
        return [g["HH"], g["E5"], g["HUB"], g["NZ"] > 0, g["SD"] > 0]


def env_of(g):
    env = {"BK": g["BK"], "BC": str(g["BC"]), "KA": f"{g['KA']:.2f}", "KB": f"{g['KB']:.3f}", "NZ": f"{g['NZ']:.1f}",
           "QMIN": str(g["QMIN"]), "SCAP": str(g["SCAP"])}
    if g["HH"]:
        env |= {"HH": "1", "HHMIN": f"{g['HHMIN']:.2f}", "HHD": str(g["HHD"])}
    if g["E5"]:
        env |= {"E5": "1", "E5D": str(g["E5D"])}
    if g["SD"]:
        env["SD"] = str(g["SD"])
    env |= {k: "1" for k in ("NOQ", "KT", "KH", "KHP") if g[k]}
    return env


def cluster(p, has_hubs):
    """Island of a puzzle: size of the target set, size of the numbers, and whether helper values are known."""
    n = len(p["targets"])
    bits = max(p["targets"]).bit_length()
    return f"t{min(n // 15, 3)}-b{min(bits // 16, 3)}-h{int(has_hubs)}"


class Bench:
    def __init__(self, a):
        self.a = a
        self.P = worker.load(a.puzzles)
        progs = worker.read_submission(a.programs)
        self.ref = {i: worker.replay(self.P[i], progs[i]) for i in self.P if i in progs}
        self.hubs = json.loads(Path(a.hubs).read_text()) if a.hubs else {}
        self.lines = {i: " ".join(map(str, [i, p["limit"], len(p["start"]), *p["start"], len(p["targets"]),
                                            *p["targets"]])) for i, p in self.P.items()}
        self.search = evolve.Search(Settings(), seed=a.seed)
        self.rng = random.Random(a.seed)
        self.lock = threading.Lock()
        self.improved, self.log = {}, []

    def solve(self, i, env, hub, seconds):
        h = hub or []
        text = self.lines[i] + (" " + " ".join(map(str, [len(h), *h])) if h else "") + "\n"
        t = time.time()
        try:
            r = subprocess.run([self.a.solver, "1"], input=text, capture_output=True, text=True, timeout=seconds,
                               env={**os.environ, **env})
            out = r.stdout
        except subprocess.TimeoutExpired:
            out = None
        sec = time.time() - t
        try:
            name, cell = out.strip().split("\t", 1)
            prog = json.loads(cell)
            if name != i:
                raise ValueError("id")
            return worker.replay(self.P[i], prog), prog, sec
        except Exception:
            return None, None, sec

    def job(self, arm, i, left, frozen):
        """One solver run for one arm. Returns what the scheduler books."""
        with self.lock:
            if arm == "baseline":
                env = worker.setting(self.rng)
                hub = self.rng.choice(self.hubs[i]) if i in self.hubs and self.rng.random() < 0.8 else []
                genome = None
            else:
                island = cluster(self.P[i], i in self.hubs)
                genome = self.frozen_pick(island) if frozen else self.search.ask(island)
                env = env_of(genome)
                hub = self.rng.choice(self.hubs[i]) if i in self.hubs and genome["HUB"] else []
        n, prog, sec = self.solve(i, env, hub, max(5.0, min(600.0, left)))
        return arm, i, genome, n, prog, sec

    def frozen_pick(self, island):
        """Held-out phase: a portfolio, not one winner. Programs are judged best-of-runs, so diverse settings matter.

        Picks uniformly among the island's niche elites that were measured at least twice, keeps 30% random
        settings, and falls back to the elites of all islands for a cluster it has not seen.
        Benchmark 1 (2026-12-23) froze single best genomes measured once each and lost 3 to 16 on held-out puzzles.
        """
        if self.rng.random() < FRESH_SHARE:
            return Settings().random(self.rng)
        names = [island] if island in self.search.islands else sorted(self.search.islands)
        pool = []
        for x in names:
            isl = self.search.islands[x]
            pool += [k for k in isl["elites"].values() if k in isl["pop"] and isl["pop"][k]["n"] >= 2]
        if not pool:
            return Settings().random(self.rng)
        return json.loads(self.rng.choice(sorted(set(pool))))

    def phase(self, panel, frozen):
        arms = ("baseline", "evolved")
        spent = {(arm, i): 0.0 for arm in arms for i in panel}
        best = {(arm, i): None for arm in arms for i in panel}
        runs = {(arm, i): 0 for arm in arms for i in panel}
        busy, pending, budget = set(), set(), self.a.seconds
        cpus = self.a.cpus

        def next_job():
            open_ = [(spent[k], k) for k in spent if spent[k] < budget and k not in busy]
            if not open_:
                return None
            # The arm that has used less goes next, then its least served puzzle: neither arm gets ahead.
            used = {arm: sum(spent[(arm, i)] for i in panel) + sum(1 for k in busy if k[0] == arm) for arm in arms}
            arm = min((k[0] for _, k in open_), key=lambda x: (used[x], x))
            k = min((k for s, k in open_ if k[0] == arm), key=lambda k: (spent[k], k[1]))
            busy.add(k)
            return pool.submit(self.job, k[0], k[1], budget - spent[k], frozen)

        with ThreadPoolExecutor(cpus) as pool:
            while True:
                while len(pending) < cpus and (f := next_job()):
                    pending.add(f)
                if not pending:
                    break
                done, pending = wait(pending, return_when=FIRST_COMPLETED)
                for f in done:
                    arm, i, genome, n, prog, sec = f.result()
                    k = (arm, i)
                    busy.discard(k)
                    spent[k] += sec
                    runs[k] += 1
                    ref = self.ref[i]
                    before = best[k] if best[k] is not None else self.ref[i]
                    if n is not None and (best[k] is None or n < best[k]):
                        best[k] = n
                    if n is not None and n < ref:
                        with self.lock:
                            if i not in self.improved or n < len(self.improved[i]["program"]):
                                self.improved[i] = {"program": prog, "arm": arm, "phase": "held_out" if frozen else "online"}
                    if genome is not None and not frozen:
                        # Credit for reaching the arm's own best so far, which is what best-of-runs rewards.
                        ratio = n / before if n is not None else 1.5
                        with self.lock:
                            self.search.tell(cluster(self.P[i], i in self.hubs), genome, [ratio, math.log10(sec + 1)])
                    self.log.append([arm, i, n, round(sec, 2)])
        results = {i: {arm: {"score": best[(arm, i)] if best[(arm, i)] is not None else math.inf,
                             "valid": best[(arm, i)] is not None, "cost": round(spent[(arm, i)], 2),
                             "seconds": round(spent[(arm, i)], 2), "runs": runs[(arm, i)],
                             "reference": self.ref[i]} for arm in arms} for i in panel}
        return results

    def run(self):
        want = self.a.panel + self.a.heldout
        order = list(dict.fromkeys(ideas.panel(self.P, self.ref, want, self.a.seed)))
        order += [i for i in sorted(self.ref) if i not in order][:max(0, want - len(order))]
        rng = random.Random(self.a.seed)
        rng.shuffle(order)
        online, held = sorted(order[:self.a.panel]), sorted(order[self.a.panel:])
        started = time.time()
        out = {"seed": self.a.seed, "cpus": self.a.cpus, "seconds_per_puzzle": self.a.seconds,
               "puzzles": {"online": online, "held_out": held}}
        r1 = self.phase(online, frozen=False)
        out["online"] = {"compare": bench.compare(r1, "baseline", "evolved"), "results": r1}
        self.checkpoint(out)
        if held:
            r2 = self.phase(held, frozen=True)
            out["held_out"] = {"compare": bench.compare(r2, "baseline", "evolved"), "results": r2}
        out["learned"] = {x: self.search.best(x) for x in sorted(self.search.islands)}
        out["evaluations"] = self.search.evaluations
        out["wall_seconds"] = round(time.time() - started)
        out["beat_reference"] = {i: {"arm": v["arm"], "phase": v["phase"], "length": len(v["program"]),
                                     "reference": self.ref[i]} for i, v in sorted(self.improved.items())}
        self.checkpoint(out)
        return out

    def checkpoint(self, out):
        self.a.out.mkdir(parents=True, exist_ok=True)
        for name, value in (("bench.json", out), ("search.json", self.search.state()),
                            ("improved.json", {i: v["program"] for i, v in self.improved.items()})):
            tmp = self.a.out / (name + ".tmp")
            tmp.write_text(json.dumps(value, separators=(",", ":")))
            os.replace(tmp, self.a.out / name)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--puzzles", required=True)
    a.add_argument("--solver", required=True)
    a.add_argument("--programs", required=True)
    a.add_argument("--hubs")
    a.add_argument("--out", type=Path, required=True)
    a.add_argument("--panel", type=int, default=40)
    a.add_argument("--heldout", type=int, default=20)
    a.add_argument("--seconds", type=float, default=60)
    a.add_argument("--cpus", type=int, default=os.cpu_count())
    a.add_argument("--seed", type=int, default=1)
    out = Bench(a.parse_args()).run()
    for phase in ("online", "held_out"):
        if phase in out:
            c = out[phase]["compare"]
            print(phase, json.dumps({k: c[k] for k in ("tasks", "candidate_better", "candidate_worse", "ties",
                                                        "total_gain", "ci95", "sign_p")}), flush=True)
    print("beat reference", len(out["beat_reference"]), "wall", out["wall_seconds"], flush=True)


if __name__ == "__main__":
    main()
