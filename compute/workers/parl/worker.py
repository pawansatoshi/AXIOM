"""Unattended PARL optimizer. Runs the compiled solver with varied settings, keeps only verified improvements.

Every program the solver finds is cleaned up and joins its puzzle's pool. After a few new ones, recombine.py looks for
a shorter program inside the pool. In between, the programs are shortened in two ways: walk.cpp swaps helper values
until one is no longer needed, and recombine.py adds other new values. Time goes to whatever saves most per second.
Without ortools only the solver and the walk run.

Checkpoints to OUT after every improvement batch, so a killed run resumes from its own files.
Usage: worker.py --puzzles P.csv --solver ./solve --programs best.csv --out DIR --seconds N [--cpus C]
"""
import argparse
import csv
import ctypes
import importlib.util
import json
import lzma
import multiprocessing
import os
import random
import signal
import subprocess
import time
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, ThreadPoolExecutor, wait
from pathlib import Path

import ideas
import recombine

RUN_LIMIT = 600  # seconds for one puzzle under one setting
POOL = 10  # programs kept per puzzle
POLISH, MIDDLES = 3, 30  # seconds and new values for a clean-up of one program
WALK, FIRST_WALK = 0.05, 0.02  # seconds per instruction for a walk from a kept program, and from a new one
FRESH = 2  # new programs before a pool is worth recombining


def replay(puzzle, prog):
    """Strict replay of the official instruction rules. Returns the instruction count."""
    if type(prog) is not list or len(prog) > 4096:
        raise ValueError("length")
    if len(json.dumps(prog, separators=(",", ":")).encode()) > 131072:
        raise ValueError("bytes")
    n, limit = puzzle["registers"], puzzle["limit"]
    mem = puzzle["start"] + [None] * (n - len(puzzle["start"]))
    need = set(puzzle["targets"]) - set(puzzle["start"])
    for op, i, j, k in prog:
        if any(type(r) is not int or not 0 <= r < n for r in (i, j, k)):
            raise ValueError("register")
        a, b = mem[i], mem[j]
        if a is None or b is None:
            raise ValueError("undefined")
        if op == "+":
            v = a + b
        elif op == "-":
            v = a - b
        elif op == "*":
            v = a * b
        elif op == "/" and a % b == 0:
            v = a // b
        else:
            raise ValueError("operation")
        if not 1 <= v <= limit:
            raise ValueError("range")
        mem[k] = v
        need.discard(v)
    if need:
        raise ValueError("missing target")
    return len(prog)


def load(path):
    with open(path, encoding="utf-8", newline="") as f:
        return {r["id"]: {"start": json.loads(r["starting_values"]), "targets": json.loads(r["targets"]),
                          "limit": int(r["value_limit"]), "registers": int(r["registers"])}
                for r in csv.DictReader(f)}


def read_submission(path):
    csv.field_size_limit(1 << 28)
    with (lzma.open if str(path).endswith(".xz") else open)(path, "rt", encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    if rows[0] != ["id", "program"]:
        raise ValueError("header")
    out = {i: json.loads(c) for i, c in rows[1:]}
    if len(out) != len(rows) - 1:
        raise ValueError("duplicate id")
    return out


def save(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, separators=(",", ":")))
    os.replace(tmp, path)


def setting(rng):
    exact = {"HH": "1", "HHMIN": "3.5", "HHD": "2"} if rng.random() < 0.7 else {}
    return {**exact, "BK": rng.choice(["8,4,2,1", "12,5,2,1", "16,6,3,1"]),
            "BC": str(rng.choice([0, 6, 10, 14, 17, 20, 24])),
            "KA": f"{rng.uniform(1.5, 3.5):.2f}", "KB": f"{rng.uniform(0.12, 0.36):.3f}",
            "SEED0": str(rng.randrange(1 << 30)), "NZ": f"{rng.choice([0, 0, 0.3, 0.6, 1.0]):.1f}"}


def end_with_parent():
    """Helper processes must not outlive a worker that is killed. Linux only."""
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--puzzles", required=True)
    a.add_argument("--solver", required=True)
    a.add_argument("--programs", required=True, help="the best program of every puzzle, as a submission file")
    a.add_argument("--walk", help="the compiled walk.cpp")
    a.add_argument("--hubs", help="JSON of puzzle id to alternative lists of helper values to build first")
    a.add_argument("--ideas", type=Path, help="JSON list of research ideas to measure and use, see ideas.py")
    a.add_argument("--panel", type=int, default=40, help="puzzles in the trial of each idea")
    a.add_argument("--out", type=Path, required=True)
    a.add_argument("--seconds", type=float, required=True)
    a.add_argument("--cpus", type=int, default=os.cpu_count())
    a.add_argument("--seed", type=int, default=1)
    a.add_argument("--recombine", type=float, default=30, help="seconds per recombination, 0 for none")
    a = a.parse_args()
    stop, begun = [], time.time()
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    P = load(a.puzzles)
    a.out.mkdir(parents=True, exist_ok=True)
    given = read_submission(a.programs)
    if set(given) != set(P):
        raise SystemExit("the programs do not cover the puzzles")
    best = {i: replay(P[i], given[i]) for i in P}
    pools, fresh = {i: [given[i]] for i in P}, dict.fromkeys(P, 0)
    recombining = a.recombine > 0 and importlib.util.find_spec("ortools") is not None
    found_file, state_file = a.out / "improved.json", a.out / "state.json"
    found = json.loads(found_file.read_text()) if found_file.exists() else {}
    for i, prog in list(found.items()):  # never trust a checkpoint without replaying it
        n = replay(P[i], prog)
        if n < best[i]:
            best[i] = n
            pools[i].append(prog)
        else:
            del found[i]
    state = json.loads(state_file.read_text()) if state_file.exists() else \
        {"tries": {}, "saved": {}, "cpu": {}, "runs": 0, "bad": 0, "timeouts": 0, "wins": [], "resumes": -1,
         "recombined": 0, "recombine_saved": 0}
    state["resumes"] += 1
    rng = random.Random(f"{a.seed}-{state['runs']}")
    lines = {i: " ".join(map(str, [i, p["limit"], len(p["start"]), *p["start"], len(p["targets"]), *p["targets"]]))
             for i, p in P.items()}

    hubs = json.loads(Path(a.hubs).read_text()) if a.hubs else {}
    at = {}  # where the last walk of a puzzle ended, a program as short as its best
    records = {}  # (kind, puzzle) -> [instructions saved, fading with every try, seconds]
    authors, measured = {}, {}  # which ideas proposed a helper list, and how each idea did

    def text_of(i, h):
        return lines[i] + (" " + " ".join(map(str, [len(h), *h])) if h else "") + "\n"

    def pick(i):
        """Most runs build the recovered helper values first; the rest check whether that still pays."""
        return rng.choice(hubs[i]) if i in hubs and rng.random() < 0.8 else []

    def priority(i):
        """Expected instructions saved per CPU second, from this puzzle's own record."""
        n = state["tries"].get(i, 0)
        gain = (state["saved"].get(i, 0) + best[i] * 0.002) / (n + 1)
        sec = state["cpu"].get(i, 0) / n if n else best[i] * 0.02
        return gain / (sec + 0.05) * rng.uniform(0.7, 1.3)

    def run(i, h, env):
        t, text = time.time(), text_of(i, h)
        try:
            r = subprocess.run([a.solver, "1"], input=text, capture_output=True, text=True,
                               timeout=RUN_LIMIT, env={**os.environ, **env})
            return i, env, polished(i, r.stdout), time.time() - t, h
        except subprocess.TimeoutExpired:
            return i, env, None, time.time() - t, h

    def think(*args, **kwargs):
        """Recombination is mostly Python, so it runs in its own processes to use every core."""
        return brain.submit(recombine.recombine, *args, **kwargs).result()

    def walk(i, prog, seed, rate):
        """A program that is at most as long as prog, or None. It is replayed like any other before it counts."""
        p, values = P[i], [s[3] for s in recombine.trace(P[i], prog)]
        text = " ".join(map(str, [i, p["limit"], p["registers"], len(prog), len(p["start"]), *p["start"],
                                  len(p["targets"]), *p["targets"], len(values), *values])) + "\n"
        out = subprocess.run([a.walk, str(max(0.5, rate * len(prog))), str(seed)], input=text, capture_output=True,
                             text=True, timeout=RUN_LIMIT).stdout
        return json.loads(out.split("\t", 1)[1]) if out else None

    def wander(i, prog, seed):
        t = time.time()
        try:
            new = walk(i, prog, seed, WALK)
        except Exception as e:
            print(f"walking {i} failed: {e!r}", flush=True)
            new = None
        return i, "walk", new and f"{i}\t{json.dumps(new)}", time.time() - t, []

    def polished(i, out):
        """The solver's program after a short clean-up, or the original if that does not help."""
        try:
            prog = json.loads(out.strip().split("\t", 1)[1])
            size = replay(P[i], prog)
            new = walk(i, prog, 1, FIRST_WALK) if a.walk else think(P[i], [prog], POLISH) if recombining else None
            return f"{i}\t{json.dumps(new)}" if new and replay(P[i], new) < size else out
        except Exception:
            return out  # take() judges it

    def combine(i, programs, seed, kind="recombine", new=0):
        t = time.time()
        try:
            prog = think(P[i], programs, a.recombine if kind == "recombine" else POLISH, seed=seed, new=new)
        except Exception as e:
            print(f"recombining {i} failed: {e!r}", flush=True)
            prog = None
        return i, kind, prog and f"{i}\t{json.dumps(prog)}", time.time() - t, []

    def take(result):
        """Book a finished run. Returns the length of its program, or None."""
        i, env, out, sec, h = result
        state["runs"] += 1
        state["recombined"] += env == "recombine"
        state["tries"][i] = state["tries"].get(i, 0) + 1
        state["cpu"][i] = round(state["cpu"].get(i, 0) + sec, 2)
        kind = env if type(env) is str else "solver"
        book = state.setdefault("kinds", {}).setdefault(kind, [0, 0, 0])  # runs, seconds, instructions saved
        book[0] += 1
        book[1] = round(book[1] + sec, 2)
        record = records.setdefault((kind, i), [0, 0])
        record[0], record[1] = record[0] * 0.7, record[1] + sec
        if out is None:
            state["timeouts"] += type(env) is dict
            return None
        try:
            name, cell = out.strip().split("\t", 1)
            prog = json.loads(cell)
            n = replay(P[i], prog)
            if name != i:
                raise ValueError("id")
        except Exception:
            state["bad"] += 1
            return None
        if env == "walk" and n <= best[i]:
            at[i] = prog
        if prog not in pools[i]:
            pools[i] = sorted([*pools[i], prog], key=len)[:POOL]
            fresh[i] += type(env) is dict
        if n < best[i]:
            gain = best[i] - n
            book[2] += gain
            record[0] += gain
            if env == "recombine":
                state["recombine_saved"] += gain
            for name in authors.get((i, tuple(h)), ()):
                measured[name]["saved"] = measured[name].get("saved", 0) + gain
            state["saved"][i] = state["saved"].get(i, 0) + gain
            state["wins"].append([i, best[i], n, env])
            best[i], found[i] = n, prog
        return n

    def trial(listed):
        """Measure each idea against our own helper values on the same puzzles, settings and seeds."""
        chosen = ideas.panel(P, best, a.panel, a.seed)
        env = {i: setting(rng) for i in chosen}
        base = dict(zip(chosen, map(take, pool.map(lambda i: run(i, (hubs.get(i) or [[]])[0], env[i]), chosen))))
        for x in listed:
            if stop or time.time() - begun > a.seconds * 0.5:
                break
            result = (try_solver if x["kind"] == "solver" else try_helpers)(x, chosen, base, env)
            measured[x["id"]] = {**measured.get(x["id"], {"saved": 0}), **result}
            print("idea", x["id"], measured[x["id"]], flush=True)
            checkpoint()

    def try_helpers(x, chosen, base, env):
        raw, error = ideas.run("helpers", x["code"], P)
        made = {i: h for i, v in raw.items() if (h := ideas.clean(v, P[i]))}
        todo = [i for i in chosen if i in made]
        mine = dict(zip(todo, map(take, pool.map(lambda i: run(i, made[i], env[i]), todo))))
        result = {**ideas.judge(base, mine), "error": error, "covers": len(made)}
        if ideas.useful(result):
            measured[x["id"]] = {"saved": 0}
            for i, h in made.items():
                if h not in hubs.setdefault(i, []):
                    hubs[i].append(h)
                authors.setdefault((i, tuple(h)), []).append(x["id"])
        return result

    def try_solver(x, chosen, base, _):
        """Whole programs count by what they add to our own, so each one is recombined with the pool."""
        def batch(some):
            raw, error = ideas.run("solver", x["code"], {i: P[i] for i in some})
            return {i: prog for i, v in raw.items() if (prog := ideas.to_program(P[i], v))}, error

        def everywhere(some):
            parts, errors = zip(*pool.map(batch, [some[k::a.cpus] for k in range(a.cpus)]))
            made = {i: prog for part in parts for i, prog in part.items()}
            mine = {i: take((i, "idea", f"{i}\t{json.dumps(prog)}", 0, [])) for i, prog in made.items()}
            old = {i: best[i] for i in made}
            if recombining:
                list(map(take, pool.map(lambda i: combine(i, [*pools[i], made[i]], 1), made)))
            return mine, sum(old[i] - best[i] for i in made), next(filter(None, errors), None)
        mine, saved, error = everywhere(chosen)
        if saved and not stop:
            saved += everywhere([i for i in P if i not in chosen])[1]
        return {**ideas.judge(base, mine), "error": error, "covers": len(mine), "saved": saved}

    def share(kinds):
        """Draw the next kind of work, in proportion to what each saved per second in this run; each keeps a chance."""
        books = [state.get("kinds", {}).get(k, [0, 0, 0]) for k in kinds]
        rates = [(saved + 1) / (seconds + 20) for _, seconds, saved in books]
        return rng.choices(kinds, [max(r, 0.05 * max(rates)) for r in rates])[0]

    def promise(kind, i):
        """Instructions a clean-up of this puzzle may save per second, from its own record. Untried puzzles look alike."""
        gain, sec = records.get((kind, i), (0, 0))
        return (gain + best[i] * 0.004) / (sec + best[i] * WALK) * rng.uniform(0.5, 1)

    def next_job():
        ready = [x for x in P if fresh[x] >= FRESH and x not in busy] if recombining else []
        kind = share(["solver", *["walk"] * bool(a.walk), *["polish"] * recombining, *["recombine"] * bool(ready)])
        if kind == "recombine":
            i = max(ready, key=best.get)
            fresh[i] = 0
            return i, pool.submit(combine, i, list(pools[i]), state["runs"])
        if kind in ("polish", "walk"):
            i = max((x for x in P if x not in busy), key=lambda x: promise(kind, x))
            if kind == "walk":  # mostly from where the last walk ended, else from another program of the pool
                prog = at.get(i) if i in at and rng.random() < 0.7 else rng.choice(pools[i][:5])
                return i, pool.submit(wander, i, prog, rng.randrange(1, 10**9))
            return i, pool.submit(combine, i, [found.get(i) or given[i]], rng.randrange(10**6), kind, MIDDLES)
        i = max((x for x in P if x not in busy), key=priority)
        return i, pool.submit(run, i, pick(i), setting(rng))

    def checkpoint():
        save(found_file, found)
        state.update(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), total=sum(best.values()))
        save(state_file, state)
        save(a.out / "ideas.json", measured)
        save(a.out / "heartbeat.json", {"at": state["updated"], "runs": state["runs"], "total": state["total"],
                                        "seed": a.seed, "elapsed": round(time.time() - begun)})

    last, busy, pending = 0, set(), set()
    with ProcessPoolExecutor(a.cpus, multiprocessing.get_context("spawn"), end_with_parent) as brain, \
            ThreadPoolExecutor(a.cpus) as pool:
        if a.ideas and state["resumes"] == 0:
            trial(json.loads(a.ideas.read_text()))
        while pending or not (stop or time.time() - begun > a.seconds):
            open_ = not (stop or time.time() - begun > a.seconds)
            while open_ and len(pending) < a.cpus:
                i, job = next_job()
                busy.add(i)
                pending.add(job)
            done, pending = wait(pending, timeout=5, return_when=FIRST_COMPLETED)
            for f in done:
                result = f.result()
                busy.discard(result[0])
                take(result)
            if time.time() - last > 15:
                checkpoint()
                last = time.time()
                print(f"{state['updated']} runs {state['runs']} total {state['total']} improved {len(found)}",
                      flush=True)
    checkpoint()
    print(f"finished runs {state['runs']} total {state['total']} improved {len(found)} bad {state['bad']} "
          f"recombined {state['recombined']} saving {state['recombine_saved']} "
          f"by kind {state.get('kinds')}", flush=True)


if __name__ == "__main__":
    main()
