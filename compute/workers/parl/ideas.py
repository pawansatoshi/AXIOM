"""Test helper-value ideas written by the research agents. Runs inside the Kaggle notebook, which has no internet.

An idea is Python source with one function, helpers(start, targets, limit), that returns values worth building first.
Its code is checked before it runs, runs in a separate limited process, and only ever hands integers to the solver.
Every program that comes out is replayed like any other, so a wrong idea can waste time but not damage a result.
"""
import ast
import json
import os
import random
import resource
import subprocess
import sys

MODULES = {"math", "itertools", "functools", "collections", "heapq", "bisect", "random", "fractions"}
FORBIDDEN = {"open", "exec", "eval", "compile", "input", "getattr", "setattr", "delattr", "globals", "locals", "vars",
             "breakpoint", "exit", "quit", "help", "memoryview", "print"}
MOST = 40  # a longer list cannot stay in the registers
RUNNER = """
import json, signal, sys
job = json.load(sys.stdin)
space = {}
exec(compile(job["code"], "idea", "exec"), space)
def late(*_):
    raise TimeoutError("too slow")
signal.signal(signal.SIGALRM, late)
out, errors = {}, []
for i, p in job["puzzles"].items():
    signal.setitimer(signal.ITIMER_REAL, 2)
    try:
        out[i] = [int(x) for x in space["helpers"](list(p["start"]), list(p["targets"]), p["limit"])][:1000]
    except Exception as e:
        errors.append(repr(e)[:200])
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
json.dump([out, len(errors), errors[:1]], sys.stdout)
"""


def problem(code):
    """Why this source may not run, or None."""
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError) as e:
        return f"syntax error: {e}"
    for n in ast.walk(tree):
        if isinstance(n, ast.Import) and any(a.name not in MODULES for a in n.names):
            return "imports only " + ", ".join(sorted(MODULES))
        if isinstance(n, ast.ImportFrom) and (n.module not in MODULES or n.level):
            return "imports only " + ", ".join(sorted(MODULES))
        name = n.id if isinstance(n, ast.Name) else n.attr if isinstance(n, ast.Attribute) else ""
        if name in FORBIDDEN or name.startswith("_") and len(name) > 1:
            return f"{name} is not allowed"
    found = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "helpers"]
    if not found or len(found[0].args.args) != 3:
        return "there must be one function helpers(start, targets, limit)"
    return None


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (600, 600))
    resource.setrlimit(resource.RLIMIT_AS, (2 << 30, 2 << 30))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    os.nice(5)


def helpers(code, puzzles):
    """The clean helper list per puzzle and an error text for the authors."""
    if why := problem(code):
        return {}, why
    job = json.dumps({"code": code, "puzzles": {i: {k: p[k] for k in ("start", "targets", "limit")}
                                               for i, p in puzzles.items()}})
    try:
        r = subprocess.run([sys.executable, "-I", "-c", RUNNER], input=job, capture_output=True, text=True, timeout=900,
                           env={}, preexec_fn=limits)
        out, failed, errors = json.loads(r.stdout)
    except (subprocess.TimeoutExpired, ValueError):
        return {}, "the process stopped: too slow, too much memory or an error outside helpers"
    clean = {}
    for i, h in out.items():
        given = {*puzzles[i]["start"], *puzzles[i]["targets"]}
        h = sorted({x for x in h if 2 <= x <= puzzles[i]["limit"]} - given)
        if 0 < len(h) <= MOST:
            clean[i] = h
    return clean, f"failed on {failed} puzzles, first error {errors[0]}" if failed else None


def panel(puzzles, best, size, seed):
    """Puzzles for a fair trial, spread evenly from cheap to costly but without the slowest."""
    order = sorted(puzzles, key=best.get)
    order = order[len(order) // 10: len(order) * 9 // 10]
    rng = random.Random(seed)
    step = len(order) / size
    return [order[int((k + rng.random()) * step)] for k in range(size)]


def judge(base, mine):
    """Compare lengths per puzzle. Kept in relative terms, because the summary goes into prompts."""
    both = [i for i in mine if mine[i] and base.get(i)]
    before, after = sum(base[i] for i in both), sum(mine[i] for i in both)
    return {"puzzles": len(both), "shorter": sum(mine[i] < base[i] for i in both),
            "longer": sum(mine[i] > base[i] for i in both),
            "change_percent": round(100 * (after - before) / before, 2) if before else None}


def useful(result):
    """Worth trying on all puzzles: it saved something for real, or shortened many programs in the trial."""
    return bool(result.get("saved") or result.get("puzzles") and 3 * result["shorter"] >= result["puzzles"])
