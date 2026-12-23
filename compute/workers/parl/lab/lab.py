"""PARL's lab: finds and tests ideas for building many numbers with few steps, on invented puzzles.

lab.py test STATE --solver ./solve   measure waiting ideas in an isolated container
lab.py think STATE                   take the next research step with free AI
lab.py rehearse --solver ./solve     run example.py through the real container
lab.py baseline --solver ./solve     recompute baseline.json, after a change of puzzles or solver

An idea is worth what it adds: its program joins our baseline programs, CP-SAT looks for the shortest mix, and the gain is
compared with what one more ordinary solver run adds. The baseline already uses the best helper idea so far, known.py. Only a larger gain on the held-out puzzles promotes it.
Promoted ideas go on to the Kaggle run, which tests them on the real puzzles.
"""
import argparse
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE)]
import ideas  # noqa: E402
import problems  # noqa: E402
import recombine  # noqa: E402
import research  # noqa: E402
import worker  # noqa: E402

IMAGE = "python:3.13-slim"
MIX = 4  # seconds of CP-SAT per puzzle
INTRO = """We build all target integers from a few start integers with + - * and exact division, using as few steps as \
possible. A step takes two values that already exist, the same one twice if you like, and gives a new value between 1 \
and limit. Every value may be reused in any later step. There are 9 to 13 targets of 28 to 50 bits.
Kinds of puzzles: targets k*(B1*B2+e1)+e2 with a few hidden bases B of 17 to 21 bits and small k, e; unrelated random \
targets; products of a few hidden factors; targets close to a few hidden centres."""
RULES = "start and targets are lists of ints, limit is an int. You may import only math, itertools, functools, collections, heapq, bisect, random, fractions, typing. No printing, no sys, no names starting with two underscores."


TASKS = {
    "helpers": f"""{INTRO}
Our solver is a search that gets better when it is told good helper values to build first. Wrong helpers make it worse.
Products of two hidden bases were bad helpers, because they cost too much to build.
Already in use, so not worth proposing again: shared divisors of target pairs, small factors and quotients of the \
targets, and values with many near multiples among the targets.
Write Python: helpers(start, targets, limit) returns a list of at most 24 helper integers, or an empty list when nothing \
is well supported. Time limit 1 second. {RULES}""",
    "solver": f"""{INTRO}
Our solver works target by target and uses about 6 to 9 steps for each. Your program is combined with ours, value by \
value, so a different structure with useful shared values is worth more than a small improvement of the same method.
Write Python: solve(start, targets, limit) returns the list of steps, each a tuple (op, a, b) with op one of '+', '-', \
'*', '/' and a, b the VALUES used, not indexes. Example: solve([3], [36], 1000) returns \
[('+', 3, 3), ('*', 6, 6)]. Every value must be from 1 to limit, so never make 0 or a negative number. Every target \
must be reached. A safe fallback is to build a number from its digits in a base that you already have. Time limit 5 \
seconds. {RULES}""",
}


def isolated(kind, code, puzzles):
    """Run in a container: no network, no environment, read-only disk, no privileges, limited memory and processes."""
    cmd = ["docker", "run", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop", "ALL", "--user", "65534",
           "--security-opt", "no-new-privileges", "--memory", "1g", "--pids-limit", "64", "--cpus", "1",
           "-v", f"{HERE / 'sandbox.py'}:/sandbox.py:ro", IMAGE, "python3", "-I", "/sandbox.py"]
    try:
        r = subprocess.run(cmd, input=json.dumps({"kind": kind, "code": code, "puzzles": puzzles}).encode(),
                           capture_output=True, timeout=240)
        got = json.loads(r.stdout)
        return got["out"], got["error"] and f"{got['failed']} times: {got['error']}"
    except (subprocess.TimeoutExpired, ValueError, KeyError):
        return {}, "the container stopped: too slow, too much memory or an error outside the function"


def solve(solver, puzzle, helpers=(), seed=1):
    line = " ".join(map(str, ["x", puzzle["limit"], len(puzzle["start"]), *puzzle["start"], len(puzzle["targets"]),
                              *puzzle["targets"], *([len(helpers), *helpers] if helpers else [])]))
    try:
        r = subprocess.run([solver, "1"], input=line + "\n", capture_output=True, text=True, timeout=60,
                           env={"SEED0": str(seed), "NZ": "0.3" if seed > 1 else "0", "HH": "1", "HHMIN": "3.5", "HHD": "2"})
        return json.loads(r.stdout.split("\t", 1)[1])
    except (subprocess.TimeoutExpired, IndexError, ValueError):
        return None


def mixed(puzzle, base, extra):
    """The shortest length when one more program joins the baseline programs."""
    try:
        size = worker.replay(puzzle, extra) if extra else None
    except Exception:
        size = None
    if size is None:
        return base["length"], None
    prog = recombine.recombine(puzzle, [*base["programs"], extra], MIX)
    lengths = [base["length"], size] + ([worker.replay(puzzle, prog)] if prog else [])
    return min(lengths), size


def measure(idea, parts, baseline, solver, runner=isolated):
    out = {}
    everything = {i: p for part in parts.values() for i, p in part.items()}
    made, error = runner(idea["kind"], idea["code"], everything)

    def one(i):
        p = everything[i]
        if i not in made:
            return i, None
        if idea["kind"] == "helpers":
            h = ideas.clean(made[i], p)
            extra = solve(solver, p, h) if h else None
        else:
            extra = ideas.to_program(p, made[i])
        return i, mixed(p, baseline[i], extra)
    with ThreadPoolExecutor(4) as pool:
        got = dict(pool.map(one, everything))
    for part, puzzles in parts.items():
        before = sum(baseline[i]["length"] for i in puzzles)
        after = sum(got[i][0] if got[i] else baseline[i]["length"] for i in puzzles)
        out[part] = round(100 * (before - after) / before, 3)
    valid = [i for i in everything if got[i] and got[i][1]]
    alone = 100 * sum(got[i][1] for i in valid) / sum(baseline[i]["length"] for i in valid) if valid else None
    better = {}
    for i in valid:
        if got[i][0] < baseline[i]["length"]:
            family = i.rsplit("-", 1)[0]
            better[family] = better.get(family, 0) + baseline[i]["length"] - got[i][0]
    detail = (f"valid on {len(valid)} of {len(everything)} puzzles" + (f", alone {alone:.0f}% of our length" if alone else "")
              + (f", steps saved by kind {better}" if better else ""))
    return {"gain_percent": out["learn"], "held_percent": out["held"], "detail": detail, "error": error}


def test(state, solver, runner=isolated):
    base = json.loads((HERE / "baseline.json").read_text())
    parts, lines = problems.load(), []
    for x in [x for x in state["ideas"] if x["status"] == "ready"]:
        x["result"] = measure(x, parts, base["puzzles"], solver, runner)
        x["status"] = "tested"
        # The learning gain is what authors see. The held-out gain only decides here, against one more ordinary run.
        x["promoted"] = x["result"]["gain_percent"] > 0 and x["result"]["held_percent"] > base["ordinary"]["held"]
        lines.append(f"{x['id']} {x['role']} {x['kind']}: {x['result']} promoted {x['promoted']}")
    return lines


def make_baseline(solver):
    parts = problems.load()
    everything = {i: p for part in parts.values() for i, p in part.items()}
    known, error = ideas.run("helpers", (HERE / "known.py").read_text(), everything)
    if error:
        raise SystemExit(f"known.py failed: {error}")

    def one(i):
        p = everything[i]
        a, b, c = (solve(solver, p, seed=s) for s in (1, 2, 3))
        d = solve(solver, p, ideas.clean(known.get(i, []), p))
        mix = recombine.recombine(p, [x for x in (a, b, d) if x], MIX * 3)
        programs = [x for x in (a, b, d, mix) if x]
        base = {"length": min(worker.replay(p, x) for x in programs), "programs": programs}
        return i, base, mixed(p, base, c)[0]
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(one, everything))
    puzzles, third = {i: b for i, b, _ in rows}, {i: n for i, _, n in rows}
    ordinary = {}
    for part, ps in parts.items():
        before = sum(puzzles[i]["length"] for i in ps)
        ordinary[part] = round(100 * (before - sum(third[i] for i in ps)) / before, 3)
    (HERE / "baseline.json").write_text(json.dumps({"ordinary": ordinary, "puzzles": puzzles}, separators=(",", ":")) + "\n")
    return f"total {sum(b['length'] for b in puzzles.values())}, one more ordinary run gains {ordinary}"


def promoted(state):
    """What the Kaggle run may take over, best held-out gain first."""
    good = sorted((x for x in state["ideas"] if x.get("promoted")), key=lambda x: -x["result"]["held_percent"])
    return [{k: x[k] for k in ("id", "role", "kind", "note", "code", "result")} for x in good[:8]]


def rehearse(solver, runner=isolated):
    """The example idea through the real container. It must be valid on every puzzle."""
    code = (HERE / "example.py").read_text()
    base = json.loads((HERE / "baseline.json").read_text())
    parts = problems.load()
    result = measure({"kind": "solver", "code": code}, parts, base["puzzles"], solver, runner)
    count = sum(map(len, parts.values()))
    if result["error"] or not result["detail"].startswith(f"valid on {count} of {count} "):
        raise SystemExit(f"rehearsal failed: {result}")
    return f"rehearsal passed: {result}"


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cmd", choices=["test", "think", "baseline", "rehearse"])
    a.add_argument("state", type=Path, nargs="?")
    a.add_argument("--solver")
    a = a.parse_args()
    if a.cmd == "baseline":
        print(make_baseline(a.solver))
        return
    if a.cmd == "rehearse":
        print(rehearse(a.solver))
        return
    file = a.state / "research.json"
    state = json.loads(file.read_text()) if file.exists() else research.fresh()
    print("\n".join(test(state, a.solver)) or "nothing to test" if a.cmd == "test" else research.step(state, TASKS, ideas.problem))
    research.trim(state)
    file.write_text(json.dumps(state, indent=1) + "\n")
    (a.state / "promoted.json").write_text(json.dumps(promoted(state), indent=1) + "\n")
    (a.state / "scoreboard.json").write_text(json.dumps(research.scoreboard(state), indent=1) + "\n")


if __name__ == "__main__":
    main()
