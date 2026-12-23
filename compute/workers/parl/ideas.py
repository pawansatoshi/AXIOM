"""Handle ideas written by the research agents, in the lab and inside the Kaggle notebook, which has no internet.

An idea is Python source with one function: helpers(start, targets, limit) returns values worth building first, and
solve(start, targets, limit) returns a whole program as steps on values. The code runs in a separate limited process
and only ever hands over numbers. Every program is replayed like any other, so a wrong idea can waste time but not
damage a result.
"""
import ast
import json
import os
import random
import resource
import subprocess
import sys
from pathlib import Path

import recombine

MODULES = {"math", "itertools", "functools", "collections", "heapq", "bisect", "random", "fractions", "typing"}
FORBIDDEN = {"open", "exec", "eval", "compile", "input", "getattr", "setattr", "delattr", "globals", "locals", "vars",
             "breakpoint", "exit", "quit", "help", "memoryview", "print"}
MOST = 40  # a longer list cannot stay in the registers
FUNCTION = {"helpers": "helpers", "solver": "solve"}
HERE = Path(__file__).resolve().parent
SANDBOX = next(f for f in (HERE / "lab/sandbox.py", HERE / "sandbox.py") if f.exists())


def problem(kind, code):
    """Why this source may not run, or None. A first filter with a clear message for the authors: what contains the
    code is the container in the lab, and the offline notebook without secrets on Kaggle."""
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
        # A private helper such as _factors is fine. Private attributes and dunder names lead out of the sandbox.
        private = "_" if isinstance(n, ast.Attribute) else "__"
        if name in FORBIDDEN or name.startswith(private) and len(name) > len(private):
            return f"{name} is not allowed"
    want = FUNCTION[kind]
    found = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == want]
    if not found or len(found[0].args.args) != 3:
        return f"there must be one function {want}(start, targets, limit)"
    return None


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (1800, 1800))
    resource.setrlimit(resource.RLIMIT_AS, (2 << 30, 2 << 30))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
    os.nice(5)


def run(kind, code, puzzles):
    """The raw output per puzzle and an error text for the authors, from a separate limited process."""
    if why := problem(kind, code):
        return {}, why
    job = json.dumps({"kind": kind, "code": code, "puzzles": {i: {k: p[k] for k in ("start", "targets", "limit")}
                                                             for i, p in puzzles.items()}})
    try:
        r = subprocess.run([sys.executable, "-I", str(SANDBOX)], input=job, capture_output=True, text=True,
                           timeout=1800, env={}, preexec_fn=limits)
        got = json.loads(r.stdout)
    except (subprocess.TimeoutExpired, ValueError):
        return {}, "the process stopped: too slow, too much memory or an error outside the function"
    return got["out"], got["error"] and f"failed on {got['failed']} puzzles, first error {got['error']}"


def clean(values, puzzle):
    """Usable helper values, or nothing if there are too many to keep."""
    h = sorted({x for x in values if 2 <= x <= puzzle["limit"]} - {*puzzle["start"], *puzzle["targets"]})
    return h if len(h) <= MOST else []


def to_program(puzzle, steps):
    """Turn steps on values into register instructions. Drops steps that are unusable, repeated or not needed. None if
    a target is not reached."""
    have, made = set(puzzle["start"]), {}
    for op, a, b in steps:
        if a not in have or b not in have or op not in "+-*/" or len(op) != 1 or op == "/" and (not b or a % b):
            continue
        v = a // b if op == "/" else {"+": a + b, "-": a - b, "*": a * b}[op]
        if not 1 <= v <= puzzle["limit"]:
            continue
        if v not in have:
            have.add(v)
            made[v] = (op, a, b, v)
    need, todo = {}, [t for t in puzzle["targets"] if t not in puzzle["start"]]
    while todo:
        v = todo.pop()
        if v not in made:
            return None
        if v not in need:
            need[v] = made[v]
            todo += [u for u in made[v][1:3] if u in made]
    return recombine.schedule(puzzle, need)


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
