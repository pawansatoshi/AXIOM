"""Adaptive reasoning: classify a task, choose fast or deep, run a dependency graph within a budget, route each step
to the method that has measured best for its kind, and stop when more work no longer pays.

Router: per (step kind, method) it keeps quality, cost and count from real verified outcomes, and chooses by an
upper confidence bound on quality per cost. Methods that have not been tried get tried, methods with negative
measured value fall out by themselves. Nothing here assumes one method is better: it has to be measured.
"""
import json
import math
import re
import time
from concurrent.futures import ThreadPoolExecutor

from . import roles

FEATURES = {
    "research": r"\b(research|hypothes|investigat|discover|novel|paper)",
    "math": r"\b(prove|proof|bound|theorem|lemma|integer|algebra|code ?rate|reed|solomon)",
    "optimize": r"\b(optimi[sz]|minimi[sz]|maximi[sz]|shorter|faster|score|search|solver)",
    "code": r"\b(code|implement|bug|test|refactor|function|repository|repo)\b",
    "external_data": r"\b(download|dataset|web|api|market|price|scrape)",
    "submission": r"\b(submit|submission|leaderboard|deadline|prize)",
    "long": r"\b(hours|overnight|campaign|background|schedule|continuous)",
    "multi_project": r"\b(projects|cross-project|shared)\b",
}


def classify(text):
    """(features, deep). Deep when the task has two or more hard features or names research or optimization."""
    t = text.lower()
    feats = {f for f, rx in FEATURES.items() if re.search(rx, t)}
    deep = len(feats & {"research", "math", "optimize", "code"}) >= 1 and (len(feats) >= 2 or len(t) > 280)
    return feats, deep


def plan(text):
    feats, deep = classify(text)
    return {"features": sorted(feats), "deep": deep, "roles": roles.team(feats, deep)}


class Router:
    def __init__(self, state=None):
        self.s = state or {}

    def choose(self, kind, methods, c=1.0):
        stats = self.s.setdefault(kind, {})
        total = sum(stats.get(m, {}).get("n", 0) for m in methods) + 1
        def ucb(m):
            st = stats.get(m)
            if not st or not st["n"]:
                return math.inf
            value = st["quality"] / max(1e-9, st["cost"])  # quality per unit of cost
            return value + c * math.sqrt(math.log(total) / st["n"])
        return max(sorted(methods), key=ucb)

    def tell(self, kind, method, quality, cost):
        st = self.s.setdefault(kind, {}).setdefault(method, {"n": 0, "quality": 0.0, "cost": 0.0})
        st["n"] += 1
        st["quality"] += quality
        st["cost"] += max(cost, 1e-6)

    def dump(self):
        return json.loads(json.dumps(self.s))


class Budget:
    def __init__(self, units, seconds):
        self.units, self.deadline, self.used = units, time.time() + seconds, 0.0

    def spend(self, n):
        self.used += n

    @property
    def left(self):
        return self.units - self.used

    def done(self):
        return self.left <= 0 or time.time() >= self.deadline


def run_dag(steps, budget, workers=4):
    """steps: {name: {"after": [names], "run": fn(inputs) -> (value, cost)}}. Independent steps run in parallel.

    A step whose inputs failed is skipped; the budget is checked before each wave, so work stops cleanly when it ends.
    """
    done, failed, out = set(), set(), {}
    order = list(steps)
    if len({*order}) != len(order):
        raise ValueError("duplicate step")
    with ThreadPoolExecutor(workers) as pool:
        while len(done | failed) < len(steps):
            if budget.done():
                break
            wave = [n for n in order if n not in done | failed and all(d in done | failed for d in steps[n]["after"])]
            if not wave:
                raise ValueError("the steps have a cycle")
            runnable = []
            for n in wave:
                if any(d in failed for d in steps[n]["after"]):
                    failed.add(n)
                else:
                    runnable.append(n)
            futures = {n: pool.submit(steps[n]["run"], {d: out[d] for d in steps[n]["after"]}) for n in runnable}
            for n, f in futures.items():
                try:
                    value, cost = f.result()
                    budget.spend(cost)
                    out[n] = value
                    done.add(n)
                except Exception as e:
                    out[n] = {"error": repr(e)[:200]}
                    failed.add(n)
    return out, sorted(done), sorted(failed)


def best_of(candidates, verify, budget, patience=3):
    """Try candidate generators until the budget ends or `patience` tries in a row bring no verified gain.

    candidates: iterator of (method, fn() -> (value, cost)); verify(value) -> score or None (lower is better).
    """
    best, since, tried = None, 0, []
    for method, fn in candidates:
        if budget.done() or since >= patience:
            break
        value, cost = fn()
        budget.spend(cost)
        score = verify(value)
        tried.append({"method": method, "score": score, "cost": cost})
        if score is not None and (best is None or score < best[0]):
            best, since = (score, value, method), 0
        else:
            since += 1
    return best, tried
