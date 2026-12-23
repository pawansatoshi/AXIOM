"""PARL campaign commands. ROOT is the workspace folder, SANTA the private santa-2026 folder.

campaign.py ROOT SANTA import    take in new checkpoints from other agents
campaign.py ROOT SANTA local     optimize on this machine, resumable with the same --out
campaign.py ROOT SANTA publish   refresh the files the scheduled background job starts from
campaign.py ROOT SANTA pull      merge results the background job has saved
"""
import argparse
import csv
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from engine import registry, store  # noqa: E402
import worker  # noqa: E402

NAME = "Kaggle-Santa-2026"
STATE_BRANCH = "parl-state"
OLD = "sv.solve(s, t, L, r, r < 2 ? 0 : 0.6)"
NEW = 'sv.solve(s, t, L, r + (getenv("SEED0") ? atoll(getenv("SEED0")) : 0), getenv("NZ") ? atof(getenv("NZ")) : 0)'


def solver_source(santa):
    code = (santa / "solver/solve.cpp").read_text()
    if code.count(OLD) != 1:
        raise SystemExit("the solver's main loop changed; update the seed patch")
    return code.replace(OLD, NEW)


def read_submission(path):
    csv.field_size_limit(1 << 28)
    with open(path, encoding="utf-8", newline="") as f:
        rows = list(csv.reader(f))
    if rows[0] != ["id", "program"]:
        raise ValueError("header")
    out = {i: json.loads(c) for i, c in rows[1:]}
    if len(out) != len(rows) - 1:
        raise ValueError("duplicate id")
    return out


def write_submission(path, progs):
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(["id", "program"])
        for i in sorted(progs):
            w.writerow([i, json.dumps(progs[i], separators=(",", ":"))])


def verifier(puzzles):
    def verify(path):
        progs = read_submission(path)
        if set(progs) != set(puzzles):
            raise ValueError("ids do not match the official puzzles")
        return sum(worker.replay(puzzles[i], progs[i]) for i in puzzles)
    return verify


def recovered_hubs(santa, puzzles):
    """Alternative lists of helper values per puzzle, from the PARL thread's own recovery modules."""
    code = """
import importlib, json, sys
sys.path.insert(0, sys.argv[1])
out = {}
for name in sys.argv[2:]:
    recover = importlib.import_module(name).recover
    for i, t in json.load(open(sys.argv[1] + "/targets.json")).items():
        h = recover(t)
        h = sorted(int(x) for x in (h[0] if isinstance(h, tuple) else h))
        if 0 < len(h) <= 40 and h not in out.setdefault(i, []):  # a longer list cannot stay in 48 registers
            out[i].append(h)
print(json.dumps({i: h for i, h in out.items() if h}))
"""
    with tempfile.TemporaryDirectory() as d:
        names = [n for n in ("bases", "bases3", "bases6") if (santa / f"solver/{n}.py").exists()]
        for f in (santa / "solver").glob("*.py"):
            (Path(d) / f.name).write_bytes(f.read_bytes())
        (Path(d) / "targets.json").write_text(json.dumps({i: p["targets"] for i, p in puzzles.items()}))
        return json.loads(subprocess.run([sys.executable, "-c", code, d, *names], capture_output=True, check=True,
                                         text=True).stdout)


def take_in(project, puzzles, santa):
    """Merge checkpoints not seen before. Only our own folder is read, never checkpoints_with_public."""
    file = project.path("Campaigns", NAME, "Experiments", "imported.json")
    seen = store.read_json(file, {})
    new = {f: d for f in sorted((santa / "checkpoints").glob("v*_submission.csv"))
           if (d := store.sha256(f)) not in seen}
    if not new:
        return "no new checkpoints"
    out = merge(project, puzzles, [read_submission(f) for f in new], "PARL thread " + ", ".join(f.name for f in new))
    store.write_json(file, {**seen, **{d: f.name for f, d in new.items()}})
    return out


def improve(best, puzzles, sources):
    """Put every shorter valid program into best. Returns the number of wins and of invalid programs."""
    wins = bad = 0
    for progs in sources:
        for i, prog in progs.items():
            try:
                n = worker.replay(puzzles[i], prog)
            except Exception:
                bad += 1
                continue
            if i not in best or n < len(best[i]):
                best[i] = prog
                wins += 1
    return wins, bad


def merge(project, puzzles, sources, provenance):
    """Keep the shortest valid program per puzzle, starting from the saved best."""
    try:
        best = read_submission(project.recover(NAME)[0])
    except FileNotFoundError:
        best = {}
    wins, bad = improve(best, puzzles, sources)
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "submission.csv"
        write_submission(out, best)
        ok, score = project.promote(NAME, out, verifier(puzzles), provenance)
    return {"promoted": ok, "score": score, "wins": wins, "invalid": bad}


def pull(project, puzzles, repo):
    """Merge the best programs the scheduled GitHub job has saved on its state branch."""
    with tempfile.TemporaryDirectory() as d:
        for name in ("best.csv", "history.jsonl"):
            data = subprocess.run(["gh", "api", "-H", "Accept: application/vnd.github.raw",
                                   f"repos/{repo}/contents/{name}?ref={STATE_BRANCH}"], capture_output=True, check=True)
            (Path(d) / name).write_bytes(data.stdout)
        print(merge(project, puzzles, [read_submission(Path(d) / "best.csv")], "background runs"))
        runs = [json.loads(x) for x in (Path(d) / "history.jsonl").read_text().splitlines()]
    usage = store.read_json(project.path("RESOURCE_USAGE.json"), {"spend_usd": 0, "runs": []})
    seen = {r["job"] for r in usage["runs"]}
    for r in runs:
        if r.get("run") and (job := f"kaggle run {r['run']}") not in seen:
            usage["runs"].append({"job": job, "provider": "kaggle-cpu", "cpu_seconds": r["cpu_seconds"],
                                  "solver_runs": r["solver_runs"], "invalid": r["invalid"], "at": r["at"]})
    store.write_json(project.path("RESOURCE_USAGE.json"), usage)


def main():
    a = argparse.ArgumentParser()
    a.add_argument("root", type=Path)
    a.add_argument("santa", type=Path)
    a.add_argument("cmd", choices=["import", "local", "publish", "pull"])
    a.add_argument("--seconds", type=int, default=900)
    a.add_argument("--seed", type=int, default=1)
    a.add_argument("--out", type=Path)
    a.add_argument("--repo", default="pawansatoshi/ai-autonomous-workspace")
    a = a.parse_args()
    project = store.Project(a.root, "PARL")
    puzzles = worker.load(a.santa / "official/puzzles.csv")
    registry.campaign(project, NAME)
    if a.cmd == "pull":
        pull(project, puzzles, a.repo)
        return
    print(take_in(project, puzzles, a.santa))
    if a.cmd == "import":
        return

    out = HERE / "job" if a.cmd == "publish" else a.out
    out.mkdir(parents=True, exist_ok=True)
    best = read_submission(project.recover(NAME)[0])
    lengths = {i: len(p) for i, p in sorted(best.items())}
    (out / "solve.cpp").write_text(solver_source(a.santa))
    (out / "hubs.json").write_text(json.dumps(recovered_hubs(a.santa, puzzles)))
    if a.cmd == "publish":
        write_submission(out / "best.csv", best)
        print("job files ready, start total", sum(lengths.values()))
        return
    (out / "lengths.json").write_text(json.dumps(lengths))
    subprocess.run(["g++", "-O2", "-march=native", "-o", out / "solve", out / "solve.cpp"], check=True)
    subprocess.run([sys.executable, HERE / "worker.py", "--puzzles", a.santa / "official/puzzles.csv",
                    "--solver", out / "solve", "--lengths", out / "lengths.json", "--hubs", out / "hubs.json",
                    "--out", out / "run", "--seconds", str(a.seconds), "--seed", str(a.seed)], check=True)
    print(merge(project, puzzles, [json.loads((out / "run/improved.json").read_text())], f"local seed {a.seed}"))


if __name__ == "__main__":
    main()
