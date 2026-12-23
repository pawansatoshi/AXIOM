"""Packs our algorithms and runs them as the challenge does: its Docker image, its limits, its checkers.

bench.py pack OUT [--solvers FOLDER]                        OUT/<slug>/ stands alone, with a copy of the shared kit
bench.py run DATA ALGORITHMS [--only SLUG] [--save FILE]    every algorithm on every public instance

DATA is what `api.py sync` wrote. A result is feasible only if the official checker accepts it and it was in time. The
limits are those of the official starter toolkit (github.com/frontieror/starter, run.py), read 23 December 2026.
"""
import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
KIT = HERE.parents[1] / "optkit"
IMAGE = "python-3.14"
CPUS, MEMORY = 2, "4096m"
MAX_ARCHIVE, MAX_SOLUTION = 4 * 1024 * 1024, 16 * 1024 * 1024
CACHE = Path(os.environ.get("FRONTIEROR_CACHE", Path.home() / ".cache" / "frontieror"))
LIMITS = (f"--memory {MEMORY} --memory-swap {MEMORY} --cpus {CPUS} --pids-limit 256 --network none --read-only "
          "--tmpfs /tmp:rw,nosuid,size=64m --cap-drop ALL --security-opt no-new-privileges --ulimit nofile=1024:1024 "
          "--ulimit core=0 --init --pull never").split()


def requirements():
    return [x.strip() for x in (HERE / "requirements.txt").read_text().splitlines() if x.strip()]


def pack(solvers, out):
    """Copy every solver folder to out and put the kit files that it imports next to it."""
    done = []
    for solver in sorted(Path(solvers).glob("*/solve.py")):
        home = Path(out) / solver.parent.name
        shutil.rmtree(home, ignore_errors=True)
        shutil.copytree(solver.parent, home, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        code = "\n".join(f.read_text() for f in home.rglob("*.py"))
        for f in KIT.glob("*.py"):
            if re.search(rf"^\s*(from|import) {f.stem}\b", code, re.M):
                shutil.copy(f, home / f.name)
        done.append(home.name)
    return done


def archive(folder):
    """The zip that a submission uploads."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(Path(folder).rglob("*")):
            if f.is_file() and "__pycache__" not in f.parts:
                z.write(f, f.relative_to(folder))
    if buf.tell() > MAX_ARCHIVE:
        raise ValueError(f"the archive has {buf.tell()} bytes, more than {MAX_ARCHIVE}")
    return buf.getvalue()


def fetch(ref):
    """Have the image in Docker: from the cache, else from the registry, which sometimes refuses shared addresses."""
    if not subprocess.run(["docker", "image", "inspect", ref], capture_output=True).returncode:
        return
    saved = CACHE / f"image-{hashlib.sha256(ref.encode()).hexdigest()[:12]}.tar"
    if saved.exists() and not subprocess.run(["docker", "load", "-q", "-i", saved], stdout=subprocess.DEVNULL).returncode:
        return
    for wait in (0, 15, 45, 90):
        time.sleep(wait)
        if not subprocess.run(["docker", "pull", "-q", ref], stdout=subprocess.DEVNULL).returncode:
            break
    else:
        raise RuntimeError("the challenge's image cannot be downloaded now")
    if os.environ.get("CI"):  # the workflow keeps this folder between runs
        CACHE.mkdir(parents=True, exist_ok=True)
        subprocess.run(["docker", "save", "-o", saved, ref], check=True)


def environment(data):
    """(image, folder with our extra packages), built inside the image as the site does. Kept for the next time."""
    image = next(i for i in json.loads((Path(data) / "images.json").read_text())["images"] if i["id"] == IMAGE)
    ref, extra = image["pull"], requirements()
    fetch(ref)
    home = CACHE / hashlib.sha256("\n".join([image["lock"], *extra]).encode()).hexdigest()[:12]
    if (home / "ready").exists():
        return ref, home / "env"
    shutil.rmtree(home, ignore_errors=True)
    (home / "env").mkdir(parents=True)
    named = {re.split(r"[^\w.-]", x)[0].lower() for x in extra}
    (home / "requirements.in").write_text("\n".join([x for x in image["packages"] if x not in named] + extra) + "\n")
    network = []
    if os.environ.get("HTTPS_PROXY"):  # a proxy on this machine, with its own certificate
        network = ["--network", "host", "-e", "HTTPS_PROXY", "-e", "HTTP_PROXY"]
        if os.environ.get("SSL_CERT_FILE"):
            network += ["-e", "SSL_CERT_FILE=/ca.crt", "-v", f"{os.environ['SSL_CERT_FILE']}:/ca.crt:ro"]
    script = ("cp /opt/python-base/requirements.lock /work/requirements.lock && uv pip compile /work/requirements.in "
              "--output-file /work/requirements.lock --python /usr/local/bin/python3 --no-header --no-annotate -q && "
              "uv venv /opt/env --python /usr/local/bin/python3 --allow-existing -q && "
              "uv pip sync /work/requirements.lock --python /opt/env/bin/python --compile-bytecode -q")
    subprocess.run(["docker", "run", "--rm", "--user", f"{os.getuid()}:{os.getgid()}", *network, "-e", "HOME=/tmp",
                    "-e", "UV_CACHE_DIR=/tmp/uv", "-v", f"{home}:/work", "-v", f"{home / 'env'}:/opt/env",
                    "--entrypoint", "", ref, "sh", "-c", script], check=True)
    (home / "ready").touch()
    return ref, home / "env"


def contained(ref, args, mounts, limit, env=(), cores=None, cwd="/work"):
    """Run in the sandbox. Returns (exit code or None if it was stopped, seconds, end of the output)."""
    name = f"frontieror-{uuid.uuid4().hex[:12]}"
    cmd = ["docker", "run", "--rm", "--name", name, "--user", f"{os.getuid()}:{os.getgid()}", *LIMITS, "-w", cwd,
           *(["--cpuset-cpus", cores] if cores else []), *(x for v in ("HOME=/tmp", *env) for x in ("-e", v)),
           *(x for m in mounts for x in ("-v", m)), "--entrypoint", "", ref, *args]
    start = time.monotonic()
    with tempfile.TemporaryFile() as log:
        p = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        try:
            code = p.wait(limit)
        except subprocess.TimeoutExpired:
            code = None
            subprocess.run(["docker", "kill", name], capture_output=True)
            p.wait()
        took = time.monotonic() - start
        log.seek(max(0, log.seek(0, 2) - 4000))
        return code, took, log.read().decode(errors="replace")


def evaluate(built, algorithm, problem, instance, limit, cores=None, keep=None):
    """Run algorithm (a folder) on an instance file of problem (its folder in DATA) and check the answer."""
    ref, env = built
    slug = Path(problem).name
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp).resolve()
        (tmp / "in").mkdir()
        (tmp / "out").mkdir()
        shutil.copy(instance, tmp / "in" / "instance.json")
        code, took, log = contained(
            ref, ["python", "solve.py", "--problem", slug, "--instance", "/work/in/instance.json", "--output",
                  "/work/out/solution.json", "--time-limit", str(limit)],
            [f"{Path(algorithm).resolve()}:/work/algorithm:ro", f"{tmp}/in:/work/in:ro", f"{tmp}/out:/work/out",
             f"{env}:/opt/env:ro"], limit,
            ["PATH=/opt/env/bin:/usr/local/bin:/usr/bin:/bin", "VIRTUAL_ENV=/opt/env", "PYTHONDONTWRITEBYTECODE=1",
             "PYTHONUNBUFFERED=1", f"OMP_NUM_THREADS={CPUS}", f"SANDBOX_PROBLEM={slug}", f"SANDBOX_TIMEOUT_S={limit}"],
            cores, "/work/algorithm")
        result = {"problem": slug, "instance": Path(instance).stem, "feasible": False, "objective": None,
                  "seconds": round(took, 1), "error": None, "log": log[-1500:]}
        answer = tmp / "out" / "solution.json"
        if code != 0:
            result["error"] = "too slow" if code is None else f"exit code {code}"
        elif not answer.is_file() or answer.stat().st_size > MAX_SOLUTION:
            result["error"] = "no solution file, or it is too large"
        else:
            _, _, said = contained(
                ref, ["python", "/work/checker/feasibility_check.py", "--instance_path", "/work/in/instance.json",
                      "--solution_path", "/work/answer/solution.json", "--result_path", "/work/out/check.json"],
                [f"{Path(problem).resolve() / 'checker'}:/work/checker:ro", f"{tmp}/in:/work/in:ro",
                 f"{tmp}/out:/work/answer:ro", f"{tmp}/out:/work/out"], 120, cores=cores)
            try:
                check = json.loads((tmp / "out" / "check.json").read_text())
                result.update(feasible=bool(check["feasible"]), objective=json.loads(answer.read_text())["objective_value"])
                if not check["feasible"]:
                    result["error"] = f"infeasible: {str(check.get('violations'))[:600]}"
            except (OSError, ValueError, KeyError, TypeError) as e:
                result["error"] = f"the checker gave no verdict ({type(e).__name__}): {said[-400:]}"
            if keep:
                shutil.copy(answer, keep)
        return result


def make(built, code, seed, size=0.6):
    """The instance that make(seed, size) of a generator file returns, as JSON text, or None."""
    ref, env = built
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp).resolve()
        run = ("import json, sys; sys.path.insert(0, '/work/code'); from made import make; "
               f"open('/work/out/i.json', 'w').write(json.dumps(make({int(seed)}, {float(size)}), "
               "default=lambda x: x.tolist(), allow_nan=False))")
        done, _, log = contained(ref, ["python", "-c", run], [f"{Path(code).resolve()}:/work/code/made.py:ro", f"{tmp}:/work/out",
                                                             f"{env}:/opt/env:ro"], 60, ["PATH=/opt/env/bin:/usr/bin:/bin"])
        if done != 0:
            print(f"the generator failed: {log[-300:]}")
            return None
        text = (tmp / "i.json").read_text()
        return text if len(text) < 50_000_000 and isinstance(json.loads(text), dict) else None


def bench(data, algorithms, only=None):
    built, jobs = environment(data), []
    for problem in sorted(p.parent for p in Path(data).glob("*/problem.json")):
        algorithm = Path(algorithms) / problem.name
        if (algorithm / "solve.py").is_file() and only in (None, problem.name):
            limits = json.loads((problem / "limits.json").read_text())
            jobs += [(algorithm, problem, i, limits[i.stem]) for i in sorted((problem / "instances").glob("*.json"))]
    slots = list(range(max(1, (os.cpu_count() or 2) // CPUS)))

    def one(job):
        slot = slots.pop()
        try:
            return evaluate(built, *job, cores=f"{slot * CPUS}-{slot * CPUS + CPUS - 1}")
        finally:
            slots.append(slot)
    with ThreadPoolExecutor(len(slots)) as pool:
        for r in pool.map(one, jobs):
            print(f"{r['problem']:16} {r['instance']:16} {'ok' if r['feasible'] else 'FAILED':6} {r['objective']} "
                  f"{r['seconds']} s {r['error'] or ''}", flush=True)
            yield r


def main():
    a = argparse.ArgumentParser()
    sub = a.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("pack")
    p.add_argument("out", type=Path)
    p.add_argument("--solvers", type=Path, default=HERE / "solvers")
    r = sub.add_parser("run")
    r.add_argument("data", type=Path)
    r.add_argument("algorithms", type=Path)
    r.add_argument("--only")
    r.add_argument("--save", type=Path)
    a = a.parse_args()
    if a.cmd == "pack":
        print(", ".join(pack(a.solvers, a.out)), f"{len(archive(a.out))} bytes zipped")
        return
    results = list(bench(a.data, a.algorithms, a.only))
    if a.save:
        a.save.write_text(json.dumps(results, indent=1) + "\n")
    sys.exit(not results or not all(x["feasible"] for x in results))


if __name__ == "__main__":
    main()
