"""Runs several solvers at once on one instance and keeps the best solution found before the deadline.

A solver file defines worker functions f(instance, report, deadline) and calls main([f, g], sense). Workers call
report(objective, solution) for every improvement and report(..., final=True) when nothing can be better. They run in
their own processes, so a crash or a hang of one never loses what another has found. Only pipes are used, because a
sandbox may have no shared memory. A worker may add state=... to a report; report.news() gives the best state that
another worker has sent since the last call, or None.
"""
import argparse
import importlib
import json
import multiprocessing as mp
import os
import signal
import subprocess
import sys
import tempfile
import time
import traceback
from multiprocessing.connection import wait



def _started():
    """When this process began. Imports before this line can take seconds, and they count against the limit."""
    try:
        with open("/proc/self/stat") as f:
            ticks = int(f.read().rsplit(")", 1)[1].split()[19])
        with open("/proc/uptime") as f:
            age = float(f.read().split()[0]) - ticks / os.sysconf("SC_CLK_TCK")
        return time.time() - age if 0 <= age < 120 else time.time()
    except (OSError, ValueError, IndexError):
        return time.time()


START = _started()


KEEP = 4  # reports of one worker that are kept in case the checker refuses the best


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


def load(name):
    """The function work of a module, imported only in its own process: some packages cannot live in one process."""
    def work(*a):
        importlib.import_module(name).work(*a)
    work.__name__ = name
    return work


def spare(worker):
    """Let a worker run mostly on time that the others leave over."""
    def nice(*a):
        os.nice(10)
        worker(*a)
    nice.__name__ = worker.__name__
    return nice


def _listen(pipes, sense, deadline, found):
    """Collect reports until the deadline.

    found keeps the best report, the best state with its objective and sender, and the best reports of every worker.
    """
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
            mine = found[2].setdefault(pipes[pipe], [])
            if better(objective, mine[-1] if mine else None):
                mine.append((objective, solution))
                del mine[1:-KEEP]  # the first report is often the safest
            if better(objective, found[0]):
                found[0] = objective, solution
                print(f"{time.time() - START:6.1f}s {pipes[pipe]} {objective}", file=sys.stderr)
            if final:
                return


def race(workers, instance, sense, deadline, every=False):
    """The best (objective, solution). sense is 'min' or 'max'. Ends early if a worker proves its result final.

    With every=True: the best few reports of every worker, best first.
    """
    ctx, pipes, procs, found = mp.get_context("fork"), {}, [], [None, None, {}]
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
    if every:
        return sorted((r for mine in found[2].values() for r in mine), key=lambda r: r[0], reverse=sense == "max")
    return found[0]


def _accepted(checker, instance_file, solution, seconds):
    """Whether the challenge's checker accepts a solution. None if it gave no verdict in time."""
    with tempfile.TemporaryDirectory() as tmp:
        try:
            with open(f"{tmp}/s.json", "w") as f:
                json.dump(solution, f, default=_plain, allow_nan=False)
        except (TypeError, ValueError):
            return False
        try:
            subprocess.run([sys.executable, checker, "--instance_path", instance_file, "--solution_path", f"{tmp}/s.json",
                            "--result_path", f"{tmp}/r.json"], timeout=seconds, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            with open(f"{tmp}/r.json") as f:
                return bool(json.load(f)["feasible"])
        except (subprocess.TimeoutExpired, OSError, ValueError, KeyError, TypeError):
            return None


def _plain(x):
    if hasattr(x, "tolist"):  # numpy arrays and numbers
        return x.tolist()
    raise TypeError(type(x).__name__)


def _first_accepted(reports, checker, instance_file, end):
    """The best report that the checker accepts, or the best at all if it never gave a verdict."""
    for r in reports:
        if time.time() > end - 0.2:
            break
        ok = _accepted(checker, instance_file, r[1], end - time.time())
        if ok:
            return r
        print(f"the checker {'refused' if ok is False else 'did not judge'} {r[0]}", file=sys.stderr)
    return reports[0] if reports else None


def main(workers, sense="min", fallback=None, margin=3.0, prepare=None, finish=None, check=None):
    """Command line contract of the challenge. margin is the time kept for writing the answer and leaving.

    prepare(instance) makes what the workers get. If answers are large, workers may report a short form of them, and
    finish(prepared, short form) builds the answer at the end. check is the challenge's checker, next to the solver: of
    all reports the best one it accepts is written. That needs a margin of its own, because workers may be wrong.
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
    stop = START + a.time_limit - max(margin, 0.05 * a.time_limit)
    if check:
        checker = os.path.join(os.path.dirname(os.path.abspath(sys.argv[0])), check)
        reports = race(workers, instance, sense, stop - 0.08 * a.time_limit, every=True)
        best = _first_accepted(reports, checker, a.instance, stop)
    else:
        best = race(workers, instance, sense, stop)
    if not best and not fallback:
        print("no worker reported a solution", file=sys.stderr, flush=True)
        os._exit(1)
    solution = best[1] if best else fallback(instance)
    if best and finish:
        solution = finish(instance, solution)
    with open(a.output, "w") as f:
        json.dump(solution, f, default=_plain)
    f.close()
    sys.stdout.flush()
    os._exit(0)
