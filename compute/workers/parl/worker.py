"""Unattended PARL optimizer. Runs the compiled solver with varied settings, keeps only verified improvements.

Checkpoints to OUT after every improvement batch, so a killed run resumes from its own files.
Usage: worker.py --puzzles P.csv --solver ./solve --lengths lengths.json --out DIR --seconds N [--cpus C]
"""
import argparse
import csv
import json
import os
import random
import signal
import subprocess
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

RUN_LIMIT = 600  # seconds for one puzzle under one setting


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


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--puzzles", required=True)
    a.add_argument("--solver", required=True)
    a.add_argument("--lengths", required=True)
    a.add_argument("--hubs", help="JSON of puzzle id to alternative lists of helper values to build first")
    a.add_argument("--out", type=Path, required=True)
    a.add_argument("--seconds", type=float, required=True)
    a.add_argument("--cpus", type=int, default=os.cpu_count())
    a.add_argument("--seed", type=int, default=1)
    a = a.parse_args()
    stop, begun = [], time.time()
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    P = load(a.puzzles)
    a.out.mkdir(parents=True, exist_ok=True)
    best = json.loads(Path(a.lengths).read_text())
    if set(best) != set(P):
        raise SystemExit("lengths do not cover the puzzles")
    found_file, state_file = a.out / "improved.json", a.out / "state.json"
    found = json.loads(found_file.read_text()) if found_file.exists() else {}
    for i, prog in list(found.items()):  # never trust a checkpoint without replaying it
        n = replay(P[i], prog)
        if n < best[i]:
            best[i] = n
        else:
            del found[i]
    state = json.loads(state_file.read_text()) if state_file.exists() else \
        {"tries": {}, "saved": {}, "cpu": {}, "runs": 0, "bad": 0, "timeouts": 0, "wins": [], "resumes": -1}
    state["resumes"] += 1
    rng = random.Random(f"{a.seed}-{state['runs']}")
    lines = {i: " ".join(map(str, [i, p["limit"], len(p["start"]), *p["start"], len(p["targets"]), *p["targets"]]))
             for i, p in P.items()}

    hubs = json.loads(Path(a.hubs).read_text()) if a.hubs else {}

    def problem(i):
        """Most runs build the recovered helper values first; the rest check whether that still pays."""
        h = rng.choice(hubs[i]) if i in hubs and rng.random() < 0.8 else []
        return lines[i] + (" " + " ".join(map(str, [len(h), *h])) if h else "") + "\n"

    def priority(i):
        """Expected instructions saved per CPU second, from this puzzle's own record."""
        n = state["tries"].get(i, 0)
        gain = (state["saved"].get(i, 0) + best[i] * 0.002) / (n + 1)
        sec = state["cpu"].get(i, 0) / n if n else best[i] * 0.02
        return gain / (sec + 0.05) * rng.uniform(0.7, 1.3)

    def run(i, text, env):
        t = time.time()
        try:
            r = subprocess.run([a.solver, "1"], input=text, capture_output=True, text=True,
                               timeout=RUN_LIMIT, env={**os.environ, **env})
            return i, env, r.stdout, time.time() - t
        except subprocess.TimeoutExpired:
            return i, env, None, time.time() - t

    def checkpoint():
        save(found_file, found)
        state.update(updated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), total=sum(best.values()))
        save(state_file, state)
        save(a.out / "best_lengths.json", best)
        save(a.out / "heartbeat.json", {"at": state["updated"], "runs": state["runs"], "total": state["total"], "seed": a.seed,
                                        "elapsed": round(time.time() - begun)})

    last, busy, pending = 0, set(), set()
    with ThreadPoolExecutor(a.cpus) as pool:
        while pending or not (stop or time.time() - begun > a.seconds):
            open_ = not (stop or time.time() - begun > a.seconds)
            while open_ and len(pending) < a.cpus:
                i = max((x for x in P if x not in busy), key=priority)
                busy.add(i)
                pending.add(pool.submit(run, i, problem(i), setting(rng)))
            done, pending = wait(pending, timeout=5, return_when=FIRST_COMPLETED)
            for f in done:
                i, env, out, sec = f.result()
                busy.discard(i)
                state["runs"] += 1
                state["tries"][i] = state["tries"].get(i, 0) + 1
                state["cpu"][i] = round(state["cpu"].get(i, 0) + sec, 2)
                if out is None:
                    state["timeouts"] += 1
                    continue
                try:
                    name, cell = out.strip().split("\t", 1)
                    prog = json.loads(cell)
                    n = replay(P[i], prog)
                    if name != i:
                        raise ValueError("id")
                except Exception:
                    state["bad"] += 1
                    continue
                if n < best[i]:
                    state["saved"][i] = state["saved"].get(i, 0) + best[i] - n
                    state["wins"].append([i, best[i], n, env])
                    best[i], found[i] = n, prog
            if time.time() - last > 15:
                checkpoint()
                last = time.time()
                print(f"{state['updated']} runs {state['runs']} total {state['total']} improved {len(found)}",
                      flush=True)
    checkpoint()
    print(f"finished runs {state['runs']} total {state['total']} improved {len(found)} bad {state['bad']}", flush=True)


if __name__ == "__main__":
    main()
