"""One step of the unattended PARL loop, run by .github/workflows/parl-background.yml without Claude.

cloud_cycle.py collect STATE OUT   if the private Kaggle notebook finished, verify its programs and save the best
cloud_cycle.py launch STATE        start the next run from the best saved programs
cloud_cycle.py trial STATE OUT     try the current code for ten minutes in a separate notebook, or show its result

STATE is a checkout of the parl-state branch. The workflow pushes it between the two steps, so results are safe
before the next run replaces them. The first run is a five-minute trial. A failed run is retried; after three
failures in a row the loop stops with an error, and cancelling the notebook on Kaggle also stops it.
--restart continues after either.
"""
import argparse
import datetime
import json
import lzma
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from engine import kaggle  # noqa: E402
import campaign  # noqa: E402
import research  # noqa: E402
import worker  # noqa: E402

JOB = HERE / "job"
COMPETITION = "santa-2026"
TITLE, TRIAL = "Santa 2026 optimizer worker", "Santa 2026 worker trial"
PACKAGES = "Santa 2026 offline packages"
WHEELS = ["ortools==9.15.6755", "absl-py", "immutabledict"]
TRIAL_SECONDS, LONG, HOURS_12, MAX_FAILURES = 300, 39600, 43200, 3


def notebook():
    owner = kaggle.username()
    return owner, f"{owner}/{TITLE.lower().replace(' ', '-')}"


def history(state):
    file = state / "history.jsonl"
    return [json.loads(x) for x in file.read_text().splitlines()] if file.exists() else []


def failures(runs):
    n = 0
    for r in reversed(runs):
        if r.get("ok") is not False:
            break
        n += 1
    return n


def add(state, **entry):
    entry["at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    with open(state / "history.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")


def load_json(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def collect(state, out, restart=False):
    """Returns (whether to launch, message)."""
    _, slug = notebook()
    runs = history(state)
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        now = "NONE"
    go, why = True, ""
    if now in ("QUEUED", "RUNNING", "CANCEL_REQUESTED"):
        go, why = False, f"notebook is {now.lower()}"
    elif now.startswith("CANCEL") and not restart:
        go, why = False, "the notebook was cancelled, so the loop stays stopped; run again with restart to continue"
    elif failures(runs) >= MAX_FAILURES and not restart:
        raise SystemExit("three runs failed in a row; read kernel.log in the artifacts, then run with restart")
    saved = state / "best.csv"
    best = campaign.read_submission(saved) if saved.exists() else {}
    published = campaign.read_submission(JOB / "best.csv")
    if not go and not any(i not in best or len(p) < len(best[i]) for i, p in published.items()):
        return False, why + ", nothing to save"

    puzzles_file = out / "puzzles.csv"
    out.mkdir(parents=True, exist_ok=True)
    puzzles_file.write_bytes(kaggle.competition_file(COMPETITION, "puzzles.csv"))
    puzzles = worker.load(puzzles_file)
    puzzles_file.unlink()  # the out folder is uploaded as an artifact
    before = sum(map(len, best.values())) or None
    campaign.improve(best, puzzles, [published])
    entry = None
    if go and now != "NONE":
        kaggle.outputs(slug, out)
        beat, solver = load_json(out / "heartbeat.json"), load_json(out / "state.json")
        wins, bad = campaign.improve(best, puzzles, [load_json(out / "improved.json")])
        entry = {"run": len([r for r in runs if "run" in r]) + 1, "ok": now == "COMPLETE" and bool(beat),
                 "kaggle": now, "seed": beat.get("seed"), "wins": wins, "invalid": bad,
                 "solver_runs": solver.get("runs"), "recombine_saved": solver.get("recombine_saved"),
                 "seconds": beat.get("elapsed"),
                 "cpu_seconds": round(sum(solver.get("cpu", {}).values()))}
    if set(best) != set(puzzles):
        raise SystemExit("the saved programs do not cover every puzzle")
    total = sum(worker.replay(puzzles[i], best[i]) for i in puzzles)
    if before and total > before:
        raise SystemExit("refusing to replace a better result")
    campaign.write_submission(saved, best)
    if restart:
        add(state, note="restarted by hand")
    if entry:
        add(state, total=total, **entry)
        notes = research.load(state)
        research.record(notes, load_json(out / "ideas.json"))
        research.save(state, notes)
    return go, f"{why or 'ready for the next run'}, saved best {total}, last run {entry}"


def packages(owner):
    """A second private notebook that holds ortools, so that the worker itself never needs the internet."""
    slug = f"{owner}/{PACKAGES.lower().replace(' ', '-')}"
    try:
        kaggle.status(slug)
    except kaggle.NotFound:
        kaggle.push(owner, PACKAGES, "import subprocess\nsubprocess.run(['pip', 'download', '--no-deps', '-d', "
                    f"'/kaggle/working', *{WHEELS}], check=True)\n", 900, internet=True)
        for _ in range(20):
            time.sleep(6)
            if str(kaggle.status(slug).get("status")).upper().endswith("COMPLETE"):
                break
    if not kaggle.is_private(slug):
        raise SystemExit("the packages notebook is not private; open it on Kaggle and fix its sharing now")
    return slug


def launch(state, seconds, title=TITLE):
    owner = kaggle.username()
    slug = f"{owner}/{title.lower().replace(' ', '-')}"
    runs = [r for r in history(state) if "run" in r]
    if not runs:
        seconds = TRIAL_SECONDS
    seed = len(runs) + 1
    command = ("set -e; g++ -O2 -march=native -o solve solve.cpp; "
               "P=$(find /kaggle/input -name puzzles.csv | head -1); "
               "pip install -q --no-index --no-deps $(find /kaggle/input -name '*.whl') || echo no ortools; "
               "python3 worker.py --puzzles \"$P\" --solver ./solve --programs best.csv.xz --hubs hubs.json --ideas ideas.json "
               f"--out /kaggle/working --seconds {seconds} --seed {seed}")
    files = {n: (JOB / n).read_bytes() for n in ("solve.cpp", "hubs.json")}
    files |= {n: (HERE / n).read_bytes() for n in ("worker.py", "recombine.py", "ideas.py")}
    # Both sets were replayed before they were saved. A trial starts from the bundled programs too, like a real run.
    best = campaign.read_submission(state / "best.csv")
    for i, prog in campaign.read_submission(JOB / "best.csv").items():
        if i not in best or len(prog) < len(best[i]):
            best[i] = prog
    start = state / "start.csv"
    campaign.write_submission(start, best)
    files["best.csv.xz"] = lzma.compress(start.read_bytes(), preset=9)
    start.unlink()
    files["sandbox.py"] = (HERE / "lab/sandbox.py").read_bytes()
    files["ideas.json"] = json.dumps(research.for_run(research.load(state))).encode()
    # The worker stops itself; the margin covers runs already in progress, up to ten minutes each.
    run = kaggle.push(owner, title, kaggle.bundle(files, command), min(seconds + 1500, HOURS_12), [COMPETITION],
                      [packages(owner)])
    if not kaggle.is_private(slug):
        raise SystemExit("the notebook is not private; open it on Kaggle and fix its sharing now")
    return f"started private run {run['version']} for {seconds} seconds with seed {seed}"


def trial(state, out, restart=False):
    """Try the current code in its own notebook, next to the real run. Shows the last trial, or starts one."""
    slug = f"{kaggle.username()}/{TRIAL.lower().replace(' ', '-')}"
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        now = "NONE"
    if now in ("QUEUED", "RUNNING"):
        return f"trial is {now.lower()}"
    if now == "NONE" or restart:
        return launch(state, 600, TRIAL)
    kaggle.outputs(slug, out)
    log = (out / "kernel.log").read_text() if (out / "kernel.log").exists() else ""
    return f"trial {now}\n{load_json(out / 'ideas.json')}\n{log[-3000:]}"


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cmd", choices=["collect", "launch", "trial"])
    a.add_argument("state", type=Path)
    a.add_argument("out", type=Path, nargs="?")
    a.add_argument("--seconds", type=int, default=LONG)
    a.add_argument("--restart", action="store_true")
    a = a.parse_args()
    if not os.environ.get("KAGGLE_API_TOKEN"):
        raise SystemExit("add the repository secret KAGGLE_API_TOKEN first")
    if a.cmd == "launch":
        if not 60 <= a.seconds <= HOURS_12 - 1500:
            raise SystemExit("seconds must be between 60 and 41700")
        print(launch(a.state, a.seconds))
        return
    if a.cmd == "trial":
        print(trial(a.state, a.out, a.restart))
        return
    go, text = collect(a.state, a.out, a.restart)
    print(text)
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as f:
        f.write(f"launch={str(go).lower()}\n")


if __name__ == "__main__":
    main()
