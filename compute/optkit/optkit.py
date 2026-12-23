"""Runs several solvers at once on one instance and keeps the best solution found before the deadline.

A solver file defines worker functions f(instance, report, deadline) and calls main([f, g], sense). Workers call
report(objective, solution) for every improvement and report(..., final=True) when nothing can be better. They run in
their own processes, so a crash or a hang of one never loses what another has found. Only pipes are used, because a
sandbox may have no shared memory.
"""
import argparse
import json
import multiprocessing as mp
import os
import signal
import sys
import time
import traceback
from multiprocessing.connection import wait

START = time.time()


def _child(worker, instance, pipe, deadline):
    best = [None]

    def report(objective, solution, final=False):
        if final or best[0] is None or abs(objective - best[0]) > 1e-9:
            best[0] = objective
            pipe.send((objective, solution, final))
    try:
        worker(instance, report, deadline)
    except Exception:
        traceback.print_exc()
    pipe.close()
    os._exit(0)


def race(workers, instance, sense, deadline):
    """The best (objective, solution). sense is 'min' or 'max'. Ends early if a worker proves its result final."""
    ctx, pipes, procs, best = mp.get_context("fork"), {}, [], None
    for w in workers:
        ours, theirs = ctx.Pipe(duplex=False)
        p = ctx.Process(target=_child, args=(w, instance, theirs, deadline), daemon=True)
        p.start()
        theirs.close()
        pipes[ours] = w.__name__
        procs.append(p)
    done = False
    while pipes and not done:
        left = deadline - time.time()
        if left <= 0:
            break
        for pipe in wait(list(pipes), left):
            try:
                objective, solution, final = pipe.recv()
            except EOFError:
                del pipes[pipe]
                continue
            better = best is None or (objective < best[0] if sense == "min" else objective > best[0])
            if better:
                best = objective, solution
                print(f"{time.time() - START:6.1f}s {pipes[pipe]} {objective}", file=sys.stderr)
            done = done or final
    for p in procs:
        if p.is_alive():
            os.kill(p.pid, signal.SIGKILL)
    return best


def main(workers, sense="min", fallback=None, margin=3.0, prepare=None):
    """Command line contract of the challenge. margin is the time kept for writing the answer and leaving."""
    a = argparse.ArgumentParser()
    a.add_argument("--problem")
    a.add_argument("--instance", required=True)
    a.add_argument("--output", required=True)
    a.add_argument("--time-limit", type=float, default=60)
    a = a.parse_args()
    with open(a.instance) as f:
        instance = json.load(f)
    if prepare:
        instance = prepare(instance)
    best = race(workers, instance, sense, START + a.time_limit - max(margin, 0.05 * a.time_limit))
    solution = best[1] if best else fallback(instance)
    with open(a.output, "w") as f:
        json.dump(solution, f)
    f.close()
    sys.stdout.flush()
    os._exit(0)
