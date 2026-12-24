"""One step of the unattended PARL loop, run by .github/workflows/parl-background.yml without Claude.

cloud_cycle.py collect STATE OUT   if the private Kaggle notebook finished, verify its programs and save the best
cloud_cycle.py launch STATE        start the next run from the best saved programs
cloud_cycle.py second STATE OUT    the same as collect for a second notebook, which only optimizes
cloud_cycle.py launch-second STATE  start that notebook again
cloud_cycle.py trial STATE OUT     try the current code for ten minutes in a separate notebook, or show its result
cloud_cycle.py bench STATE OUT --results FOLDER
                                   run the frontier benchmark in its own notebook, or collect its report into FOLDER
cloud_cycle.py absorb STATE FILE...  merge the shorter programs a benchmark found, each replayed, into STATE

STATE is a checkout of the parl-state branch. The workflow pushes it between the two steps, so results are safe
before the next run replaces them. The first run is a five-minute trial. A failed run is retried; after three
failures in a row the loop stops with an error, and cancelling the notebook on Kaggle also stops it.
--restart continues after either.
"""
import argparse
import datetime
import hashlib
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
TRIAL_RUN = 600  # seconds
TITLE, TRIAL = "Santa 2026 optimizer worker", "Santa 2026 worker trial"
SECOND = "Santa 2026 second worker"
BENCH = "AXIOM frontier bench"
MAX_BENCH = 8  # runs before the chain stops by itself; restart continues
BENCH_ARGS = "--panel 40 --heldout 20 --seconds 180"  # 60 puzzles x 2 arms x 180 s on 4 cores: about 1.5 hours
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


def launch(state, seconds, title=TITLE, with_ideas=True, seed=None):
    owner = kaggle.username()
    slug = f"{owner}/{title.lower().replace(' ', '-')}"
    runs = [r for r in history(state) if "run" in r]
    if not runs:
        seconds = TRIAL_SECONDS
    seed = seed or len(runs) + 1
    command = ("set -e; g++ -O2 -march=native -o solve solve.cpp; g++ -O2 -march=native -o walk walk.cpp; "
               "P=$(find /kaggle/input -name puzzles.csv | head -1); "
               "pip install -q --no-index --no-deps $(find /kaggle/input -name '*.whl') || echo no ortools; "
               "python3 worker.py --puzzles \"$P\" --solver ./solve --walk ./walk --programs best.csv.xz --hubs hubs.json --ideas ideas.json "
               f"--out /kaggle/working --seconds {seconds} --seed {seed}")
    files = {n: (JOB / n).read_bytes() for n in ("solve.cpp", "walk.cpp", "hubs.json")}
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
    files["ideas.json"] = json.dumps(research.for_run(research.load(state)) if with_ideas else []).encode()
    # The worker stops itself; the margin covers runs already in progress, up to ten minutes each.
    run = kaggle.push(owner, title, kaggle.bundle(files, command), min(seconds + 1500, HOURS_12), [COMPETITION],
                      [packages(owner)])
    if not kaggle.is_private(slug):
        raise SystemExit("the notebook is not private; open it on Kaggle and fix its sharing now")
    return f"started private run {run['version']} for {seconds} seconds with seed {seed}"


def trial(state, out, restart=False, seconds=TRIAL_RUN):
    """Try the current code in its own notebook, next to the real run. Shows the last trial, or starts one.
    A longer trial only optimizes: it leaves out the measuring of ideas."""
    slug = f"{kaggle.username()}/{TRIAL.lower().replace(' ', '-')}"
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        now = "NONE"
    if now in ("QUEUED", "RUNNING"):
        return f"trial is {now.lower()}"
    if now == "NONE" or restart:
        return launch(state, seconds, TRIAL, with_ideas=seconds == TRIAL_RUN)
    kaggle.outputs(slug, out)
    log = (out / "kernel.log").read_text() if (out / "kernel.log").exists() else ""
    return f"trial {now}\n{load_json(out / 'ideas.json')}\n{log[-3000:]}"


def collect_trial(state, out):
    """Recover completed trial gains without restarting or touching the trial notebook."""
    slug = f"{kaggle.username()}/{TRIAL.lower().replace(' ', '-')}"
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        return "no trial yet"
    if now != "COMPLETE":
        return f"trial is {now.lower()}"
    out.mkdir(parents=True, exist_ok=True)
    kaggle.outputs(slug, out)
    return absorb(state, [out / "improved.json"], "completed trial")


def second(state, out):
    """Merge what the second notebook found. Returns (whether to launch it, message). Safe to repeat."""
    slug = f"{kaggle.username()}/{SECOND.lower().replace(' ', '-')}"
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        return True, "no second notebook yet"
    if now in ("QUEUED", "RUNNING", "CANCEL_REQUESTED"):
        return False, f"second notebook is {now.lower()}"
    if now.startswith("CANCEL"):
        return False, "the second notebook was cancelled, so it stays stopped"
    out.mkdir(parents=True, exist_ok=True)
    kaggle.outputs(slug, out)
    seen = [r for r in history(state) if "second" in r]
    beat = load_json(out / "heartbeat.json")
    text = absorb(state, [out / "improved.json"], "second notebook")
    key = beat.get("at") or f"no result {len(seen) + 1}"
    if not seen or seen[-1]["second"] != key:
        seen.append({"second": key, "ok": now == "COMPLETE" and bool(beat)})
        add(state, **seen[-1], kaggle=now, seed=beat.get("seed"), kinds=load_json(out / "state.json").get("kinds"))
    if failures(seen) >= MAX_FAILURES:
        return False, text + "; three runs of the second notebook failed in a row, so it stays stopped"
    return True, text


def bench_files():
    """Everything frontier_bench.py imports, with the paths it expects. test_frontier imports from exactly these."""
    files = {n: (JOB / n).read_bytes() for n in ("solve.cpp", "hubs.json")}
    files |= {n: (HERE / n).read_bytes() for n in ("worker.py", "recombine.py", "ideas.py", "frontier_bench.py")}
    files |= {f"frontier/{f.name}": f.read_bytes() for f in sorted((HERE.parents[1] / "frontier").glob("*.py"))}
    files["sandbox.py"] = (HERE / "lab/sandbox.py").read_bytes()  # ideas.py runs code through it
    return files


def bench(state, out, results, restart=False, collect_only=False):
    """The frontier benchmark in its own private notebook, next to the real run. Never replaces a better program."""
    owner = kaggle.username()
    slug = f"{owner}/{BENCH.lower().replace(' ', '-')}"
    try:
        now = str(kaggle.status(slug).get("status", "QUEUED")).split(".")[-1].upper()
    except kaggle.NotFound:
        now = "NONE"
    if now in ("QUEUED", "RUNNING", "CANCEL_REQUESTED"):
        return f"bench is {now.lower()}"
    results.mkdir(parents=True, exist_ok=True)
    done = load_json(results / "collected.json")
    if now != "NONE" and not restart:
        kaggle.outputs(slug, out)
        report = load_json(out / "bench.json")
        if not report:
            return f"bench {now}, no report; run with restart to try again\n" + (
                (out / "kernel.log").read_text()[-3000:] if (out / "kernel.log").exists() else "")
        key = hashlib.sha256(json.dumps(report, sort_keys=True).encode()).hexdigest()[:16]
        if key in done and len(done) >= MAX_BENCH:
            return f"bench result {key} was already collected and {MAX_BENCH} runs are done; restart for more"
        if key not in done:
            improved = load_json(out / "improved.json")
            (results / f"improved-{key}.json").write_text(json.dumps(improved, separators=(",", ":")) + "\n")
            summary = {"key": key, "kaggle": now, "collected": datetime.datetime.now(datetime.timezone.utc).isoformat(
                timespec="seconds"), "shorter_programs": len(improved),
                **{p: report[p]["compare"] for p in ("online", "held_out") if p in report},
                **{k: report.get(k) for k in ("seed", "cpus", "seconds_per_puzzle", "evaluations", "wall_seconds",
                                              "learned", "beat_reference")}}
            (results / f"bench-{key}.json").write_text(json.dumps(summary, indent=1) + "\n")
            (results / "collected.json").write_text(json.dumps({**done, key: summary["collected"]}, indent=1) + "\n")
            done = {**done, key: summary["collected"]}
            print(f"collected bench {key} with {len(improved)} programs shorter than the start; absorb merges them")
        if len(done) >= MAX_BENCH:
            return f"{len(done)} benchmark runs are done; run with restart for more"
    if collect_only:
        return "collected" if now != "NONE" else "no bench yet"
    seed = len(done) + 1  # the next run starts by itself, so research goes on without anyone online
    command = ("set -e; g++ -O2 -march=native -o solve solve.cpp; "
               "P=$(find /kaggle/input -name puzzles.csv | head -1); "
               f"python3 frontier_bench.py --puzzles \"$P\" --solver ./solve --programs best.csv.xz --hubs hubs.json "
               f"--out /kaggle/working {BENCH_ARGS} --seed {seed}")
    files = bench_files()
    files["best.csv.xz"] = lzma.compress((state / "best.csv").read_bytes(), preset=9)
    run = kaggle.push(owner, BENCH, kaggle.bundle(files, command), 3 * 3600, [COMPETITION])
    if not kaggle.is_private(slug):
        raise SystemExit("the notebook is not private; open it on Kaggle and fix its sharing now")
    return f"started private bench run {run['version']} with seed {seed}"


def absorb(state, files, note="frontier bench programs"):
    """Merge the shorter programs of benchmark runs into STATE/best.csv after replaying each. Safe to repeat."""
    out = state.parent / "absorb-tmp"
    out.mkdir(exist_ok=True)
    puzzles_file = out / "puzzles.csv"
    puzzles_file.write_bytes(kaggle.competition_file(COMPETITION, "puzzles.csv"))
    puzzles = worker.load(puzzles_file)
    puzzles_file.unlink()
    best = campaign.read_submission(state / "best.csv")
    before = sum(map(len, best.values()))
    wins, bad = campaign.improve(best, puzzles, [load_json(f) for f in files])
    if set(best) != set(puzzles):
        raise SystemExit("the saved programs do not cover every puzzle")
    total = sum(worker.replay(puzzles[i], best[i]) for i in puzzles)
    if total > before:
        raise SystemExit("refusing to replace a better result")
    if wins:
        campaign.write_submission(state / "best.csv", best)
        add(state, total=total, note=note, wins=wins, invalid=bad)
    return f"merged {wins} shorter programs ({bad} invalid), total {before} -> {total}"


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cmd", choices=["collect", "launch", "second", "launch-second", "trial", "bench", "absorb", "collect-trial"])
    a.add_argument("state", type=Path)
    a.add_argument("out", type=Path, nargs="*")
    a.add_argument("--seconds", type=int, default=LONG)
    a.add_argument("--restart", action="store_true")
    a.add_argument("--trial-seconds", type=int, default=TRIAL_RUN)
    a.add_argument("--results", type=Path, help="bench: the folder that keeps benchmark reports")
    a.add_argument("--collect-only", action="store_true", help="bench: collect a finished run but start none")
    a = a.parse_args()
    if not os.environ.get("KAGGLE_API_TOKEN"):
        raise SystemExit("add the repository secret KAGGLE_API_TOKEN first")
    if a.cmd == "launch-second":
        count = len([r for r in history(a.state) if "second" in r])
        print(launch(a.state, LONG, SECOND, with_ideas=False, seed=1001 + count))
        return
    if a.cmd == "launch":
        if not 60 <= a.seconds <= HOURS_12 - 1500:
            raise SystemExit("seconds must be between 60 and 41700")
        print(launch(a.state, a.seconds))
        return
    if a.cmd == "absorb":
        print(absorb(a.state, a.out))
        return
    a.out = a.out[0] if a.out else None
    if a.cmd == "bench":
        print(bench(a.state, a.out, a.results, a.restart, a.collect_only))
        return
    if a.cmd == "collect-trial":
        print(collect_trial(a.state, a.out))
        return
    if a.cmd == "trial":
        print(trial(a.state, a.out, a.restart, a.trial_seconds))
        return
    go, text = second(a.state, a.out) if a.cmd == "second" else collect(a.state, a.out, a.restart)
    print(text)
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as f:
        f.write(f"launch={str(go).lower()}\n")


if __name__ == "__main__":
    main()
