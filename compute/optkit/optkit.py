"""Runs several solvers at once on one instance and keeps the best solution found before the deadline.

A solver file defines worker functions f(instance, report, deadline) and calls main([f, g], sense). Workers call
report(objective, solution) for every improvement and report(..., final=True) when nothing can be better. They run in
their own processes, so a crash or a hang of one never loses what another has found. Only pipes are used, because a
sandbox may have no shared memory. A worker may add state=... to a report; report.news() gives the best state that
another worker has sent since the last call, or None.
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

    def report(objective, solution, final=False, state=None):
        if final or best[0] is None or abs(objective - best[0]) > 1e-9:
            best[0] = objective
            pipe.send((objective, solution, final, state))

    def news():  # a question and an answer: nobody ever writes to a process that is not reading
        pipe.send(None)
        return pipe.recv()
    report.news = news
    try:
        worker(instance, report, deadline)
    except Exception:
        traceback.print_exc()
    pipe.close()
    os._exit(0)


def spare(worker):
    """Let a worker run mostly on time that the others leave over."""
    def nice(*a):
        os.nice(10)
        worker(*a)
    nice.__name__ = worker.__name__
    return nice


def _listen(pipes, sense, deadline, found):
    """Collect reports until the deadline. found keeps [best report, best state with its objective and sender]."""
    given = {}

    def better(a, b):
        return b is None or (a < b[0] if sense == "min" else a > b[0])
    while pipes and time.time() < deadline:
        for pipe in wait(list(pipes), max(0, deadline - time.time())):
            try:
                message = pipe.recv()
            except (EOFError, ConnectionResetError):
                del pipes[pipe]
                continue
            if message is None:
                new = found[1] if found[1] and found[1][2] is not pipe and given.get(pipe) is not found[1] else None
                given[pipe] = found[1]
                pipe.send(new and new[:2])
                continue
            objective, solution, final, state = message
            if state is not None and better(objective, found[1]):
                found[1] = objective, state, pipe
            if better(objective, found[0]):
                found[0] = objective, solution
                print(f"{time.time() - START:6.1f}s {pipes[pipe]} {objective}", file=sys.stderr)
            if final:
                return


def race(workers, instance, sense, deadline):
    """The best (objective, solution). sense is 'min' or 'max'. Ends early if a worker proves its result final."""
    ctx, pipes, procs, found = mp.get_context("fork"), {}, [], [None, None]
    for w in workers:
        ours, theirs = ctx.Pipe()
        p = ctx.Process(target=_child, args=(w, instance, theirs, deadline), daemon=True)
        p.start()
        theirs.close()
        pipes[ours] = w.__name__
        procs.append(p)

    def late(*_):
        raise TimeoutError
    signal.signal(signal.SIGALRM, late)
    signal.setitimer(signal.ITIMER_REAL, max(0.01, deadline + 0.3 - time.time()))  # in case a pipe hangs
    try:
        _listen(pipes, sense, deadline, found)
        signal.setitimer(signal.ITIMER_REAL, 0)
    except TimeoutError:
        print("stopped by the alarm", file=sys.stderr)
    for p in procs:
        if p.is_alive():
            os.kill(p.pid, signal.SIGKILL)
    return found[0]


def main(workers, sense="min", fallback=None, margin=3.0, prepare=None, finish=None):
    """Command line contract of the challenge. margin is the time kept for writing the answer and leaving.

    prepare(instance) makes what the workers get. If answers are large, workers may report a short form of them, and
    finish(prepared, short form) builds the answer at the end.
    """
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
    if best and finish:
        solution = finish(instance, solution)
    with open(a.output, "w") as f:
        json.dump(solution, f)
    f.close()
    sys.stdout.flush()
    os._exit(0)
