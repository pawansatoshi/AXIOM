"""PARL campaign commands: launch a background run, check it, collect it, or run the worker here.

campaign.py ROOT SANTA import|launch|status|collect|local [options]
ROOT is the workspace folder, SANTA the private santa-2026 folder with official/ and solver/.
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
from engine import kaggle, registry, store  # noqa: E402
from engine.jobs import Queue  # noqa: E402
import worker  # noqa: E402

NAME = "Kaggle-Santa-2026"
OLD = "sv.solve(s, t, L, r, r < 2 ? 0 : 0.6)"
NEW = 'sv.solve(s, t, L, r + (getenv("SEED0") ? atoll(getenv("SEED0")) : 0), getenv("NZ") ? atof(getenv("NZ")) : 0)'
TITLE = "Santa 2026 optimizer worker"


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
    """Helper values per puzzle, from the PARL thread's own recovery code. Puzzles without any are left out."""
    code = ("import json, sys; sys.path.insert(0, sys.argv[1]); from bases3 import recover; "
            "print(json.dumps({i: h for i, t in json.load(sys.stdin).items() if (h := recover(t))}))")
    r = subprocess.run([sys.executable, "-c", code, santa / "solver"], capture_output=True, check=True, text=True,
                       input=json.dumps({i: p["targets"] for i, p in puzzles.items()}))
    return json.loads(r.stdout)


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


def merge(project, puzzles, sources, provenance):
    """Keep the shortest valid program per puzzle, starting from the saved best."""
    try:
        best = read_submission(project.recover(NAME)[0])
    except FileNotFoundError:
        best = {}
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
    with tempfile.TemporaryDirectory() as d:
        out = Path(d) / "submission.csv"
        write_submission(out, best)
        ok, score = project.promote(NAME, out, verifier(puzzles), provenance)
    return {"promoted": ok, "score": score, "wins": wins, "invalid": bad}


def main():
    a = argparse.ArgumentParser()
    a.add_argument("root", type=Path)
    a.add_argument("santa", type=Path)
    a.add_argument("cmd", choices=["import", "launch", "status", "collect", "local"])
    a.add_argument("--owner")
    a.add_argument("--seconds", type=int, default=39600)
    a.add_argument("--seed", type=int, default=1)
    a.add_argument("--out", type=Path)
    a = a.parse_args()
    project = store.Project(a.root, "PARL")
    puzzles = worker.load(a.santa / "official/puzzles.csv")
    queue = Queue(project)
    active = project.path("Campaigns", NAME, "Experiments", "active.json")

    if a.cmd == "import":
        registry.campaign(project, NAME)
        print(take_in(project, puzzles, a.santa))
        return

    if a.cmd in ("launch", "local"):
        registry.campaign(project, NAME)
        print(take_in(project, puzzles, a.santa))
        hubs = recovered_hubs(a.santa, puzzles)
        lengths = {i: len(p) for i, p in read_submission(project.recover(NAME)[0]).items()}
        code = solver_source(a.santa)
    if a.cmd == "local":
        a.out.mkdir(parents=True, exist_ok=True)
        (a.out / "solve.cpp").write_text(code)
        (a.out / "lengths.json").write_text(json.dumps(lengths))
        (a.out / "hubs.json").write_text(json.dumps(hubs))
        subprocess.run(["g++", "-O2", "-march=native", "-o", a.out / "solve", a.out / "solve.cpp"], check=True)
        subprocess.run([sys.executable, HERE / "worker.py", "--puzzles", a.santa / "official/puzzles.csv",
                        "--solver", a.out / "solve", "--lengths", a.out / "lengths.json",
                        "--hubs", a.out / "hubs.json", "--out", a.out / "run",
                        "--seconds", str(a.seconds), "--seed", str(a.seed)], check=True)
        print(merge(project, puzzles, [json.loads((a.out / "run/improved.json").read_text())], f"local seed {a.seed}"))
        return

    if a.cmd == "launch":
        with project.lock("launch", ttl=900):
            if store.read_json(active):
                raise SystemExit("a background run is already recorded; collect it first")
            command = (
                "set -e; g++ -O2 -march=native -o solve solve.cpp; "
                "P=$(find /kaggle/input -name puzzles.csv | head -1); "
                "python3 worker.py --puzzles \"$P\" --solver ./solve --lengths lengths.json --hubs hubs.json "
                f"--out /kaggle/working --seconds {a.seconds} --seed {a.seed}")
            script = kaggle.bundle({"solve.cpp": code.encode(), "worker.py": (HERE / "worker.py").read_bytes(),
                                    "lengths.json": json.dumps(lengths).encode(),
                                    "hubs.json": json.dumps(hubs).encode()}, command)
            info = kaggle.push(a.owner, TITLE, script, min(a.seconds + 1500, 43200), ["santa-2026"])
            key = f"kaggle-{info['version']}-seed{a.seed}"
            store.write_json(active, {**info, "job": key, "launched": store.now(), "seconds": a.seconds})
        queue.add(key, "kaggle", version=info["version"], seconds=a.seconds)
        queue.claim("kaggle", "kaggle", a.seconds + 7200)
        project.log("launched", **info, seconds=a.seconds, start=sum(lengths.values()))
        print(info, "private:", kaggle.is_private(info["slug"]))
        return

    run = store.read_json(active)
    if not run:
        raise SystemExit("no background run is recorded")
    st = kaggle.status(run["slug"])
    print(run, st)
    if a.cmd == "status":
        return
    if st.get("status", "").upper().split(".")[-1] in ("QUEUED", "RUNNING"):
        raise SystemExit("still running")
    folder = project.path("Campaigns", NAME, "Experiments", run["job"])
    print(kaggle.outputs(run["slug"], folder))
    result, state = {}, store.read_json(folder / "state.json", {})
    if (folder / "improved.json").exists():
        result = merge(project, puzzles, [json.loads((folder / "improved.json").read_text())], run["job"])
    cpu = round(sum(state.get("cpu", {}).values()))
    usage = store.read_json(project.path("RESOURCE_USAGE.json"), {"spend_usd": 0, "runs": []})
    usage["runs"].append({"job": run["job"], "provider": "kaggle-cpu", "cpu_seconds": cpu, "at": store.now()})
    store.write_json(project.path("RESOURCE_USAGE.json"), usage)
    project.log("collected", job=run["job"], status=st, cpu_seconds=cpu, solver_runs=state.get("runs"), **result)
    queue.finish(run["job"], "kaggle", bool(result), **result)
    active.unlink()
    print(result, "cpu seconds", cpu)


if __name__ == "__main__":
    main()
