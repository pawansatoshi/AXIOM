"""Runs one generated idea. Meant for a container without network, secrets or a writable disk, see lab.py.

Reads {"kind", "code", "puzzles"} on standard input and writes {"out": {puzzle: result}, "error"} to standard output.
"""
import json
import os
import signal
import sys

SECONDS = {"helpers": 2, "solver": 6}
FUNCTION = {"helpers": "helpers", "solver": "solve"}


def late(*_):
    raise TimeoutError("too slow")


def main():
    job, pipe = json.load(sys.stdin), os.dup(1)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)  # whatever the idea prints is dropped
    signal.signal(signal.SIGALRM, late)
    out, errors, space = {}, [], {}
    try:
        exec(compile(job["code"], "idea", "exec"), space)
        run = space[FUNCTION[job["kind"]]]
    except Exception as e:
        run, errors = None, [repr(e)[:200]]
    for i, p in job["puzzles"].items() if run else ():
        signal.alarm(SECONDS[job["kind"]])
        try:
            got = run(list(p["start"]), list(p["targets"]), p["limit"])
            out[i] = [int(x) for x in got][:200] if job["kind"] == "helpers" else \
                [[str(o), int(a), int(b)] for o, a, b in got][:4096]
        except Exception as e:
            errors.append(repr(e)[:200])
        finally:
            signal.alarm(0)
    os.write(pipe, json.dumps({"out": out, "failed": len(errors), "error": errors[0] if errors else None}).encode())


if __name__ == "__main__":
    main()
