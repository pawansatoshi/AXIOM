"""One step of the unattended PARL loop, run by .github/workflows/parl-background.yml.

If the private Kaggle notebook is still working, do nothing. If it finished, save its results and start the next run
from the shortest lengths known. The first run is a five-minute trial. Cancelling the notebook on Kaggle stops the loop.
Usage: cloud_cycle.py OUT [--seconds N] [--restart]
"""
import argparse
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1])]
from engine import kaggle  # noqa: E402

TITLE = "Santa 2026 optimizer worker"
TRIAL, HOURS_12 = 300, 43200


def step(out, seconds, restart=False):
    owner = kaggle.username()
    slug = f"{owner}/{TITLE.lower().replace(' ', '-')}"
    lengths = json.loads((HERE / "job/lengths.json").read_text())
    seed = 1
    try:
        state = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        state, seconds = "NONE", TRIAL
    if state in ("QUEUED", "RUNNING", "CANCEL_REQUESTED"):
        return f"notebook is {state.lower()}, nothing to do"
    if state.startswith("CANCEL") and not restart:
        return "the notebook was cancelled, so the loop stays stopped; run again with restart to continue"
    if state != "NONE":
        kaggle.outputs(slug, out)
        if (out / "best_lengths.json").exists():
            for i, n in json.loads((out / "best_lengths.json").read_text()).items():
                lengths[i] = min(lengths[i], n)
            seed = json.loads((out / "heartbeat.json").read_text())["seed"] + 1
        elif not restart:
            raise SystemExit("the last run left no results; read kernel.log in the artifact, then run with restart")
    command = ("set -e; g++ -O2 -march=native -o solve solve.cpp; "
               "P=$(find /kaggle/input -name puzzles.csv | head -1); "
               "python3 worker.py --puzzles \"$P\" --solver ./solve --lengths lengths.json --hubs hubs.json "
               f"--out /kaggle/working --seconds {seconds} --seed {seed}")
    files = {n: (HERE / "job" / n).read_bytes() for n in ("solve.cpp", "hubs.json")}
    files |= {"worker.py": (HERE / "worker.py").read_bytes(), "lengths.json": json.dumps(lengths).encode()}
    # The worker stops itself; the margin covers runs already in progress, up to ten minutes each.
    run = kaggle.push(owner, TITLE, kaggle.bundle(files, command), min(seconds + 1500, HOURS_12), ["santa-2026"])
    if not kaggle.is_private(slug):
        raise SystemExit("the notebook is not private; open it on Kaggle and fix its sharing now")
    return f"started private run {run['version']} for {seconds} seconds"


def main():
    a = argparse.ArgumentParser()
    a.add_argument("out", type=Path)
    a.add_argument("--seconds", type=int, default=39600)
    a.add_argument("--restart", action="store_true")
    a = a.parse_args()
    if not os.environ.get("KAGGLE_API_TOKEN"):
        raise SystemExit("add the repository secret KAGGLE_API_TOKEN first")
    if not 60 <= a.seconds <= HOURS_12 - 1500:
        raise SystemExit("seconds must be between 60 and 41700")
    print(step(a.out, a.seconds, a.restart))


if __name__ == "__main__":
    main()
