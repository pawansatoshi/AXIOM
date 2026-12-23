"""Keeps what we submitted, what it scored officially, and the best version of every solver.

ledger.py submit STATE ALGORITHMS NOTE   send the algorithms (see api.submit) and keep an exact copy
ledger.py update STATE                   fetch results that are still open and choose the best versions again
ledger.py show STATE                     scores per submission and problem

STATE/submissions/<id>/ holds record.json and the zip that was sent. STATE/best.json names, for every problem, the
submission with the best official score. Fewer seconds do not matter here, because the site breaks ties by itself.
"""
import datetime
import io
import json
import shutil
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import api  # noqa: E402
import bench  # noqa: E402

DONE = ("completed", "failed")


def records(state):
    found = [json.loads(f.read_text()) for f in Path(state).glob("submissions/*/record.json")]
    return sorted(found, key=lambda r: r["at"])


def _write(state, record):
    (Path(state) / "submissions" / record["id"] / "record.json").write_text(json.dumps(record, indent=1) + "\n")


def submit(state, algorithms, note):
    sent = bench.archive(algorithms)
    name = str(api.submit(algorithms)["id"])
    home = Path(state) / "submissions" / name
    home.mkdir(parents=True)
    (home / "algorithms.zip").write_bytes(sent)
    _write(state, {"id": name, "at": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
                   "note": note, "result": None})
    return f"submitted {name}"


def update(state):
    lines = []
    for r in records(state):
        if (r["result"] or {}).get("status") not in DONE:
            r["result"] = api.result(r["id"])
            _write(state, r)
            lines.append(f"{r['id']}: {r['result']['status']} {r['result']['score']} {r['result'].get('progress') or ''}")
    best = {}
    for r in records(state):
        for p in (r["result"] or {}).get("problems", []):
            if p["score"] is not None and p["score"] > best.get(p["slug"], {"score": -1})["score"]:
                best[p["slug"]] = {"submission": r["id"], "score": p["score"]}
    (Path(state) / "best.json").write_text(json.dumps(best, indent=1, sort_keys=True) + "\n")
    used = {b["submission"] for b in best.values()} | {r["id"] for r in records(state)[-2:]}
    for f in Path(state).glob("submissions/*/algorithms.zip"):
        if f.parent.name not in used:
            f.unlink()  # older ones stay in the branch's history, and the Drive backup stays small
    return "\n".join(lines) or "no open results"


def restore(state, slug, out):
    """Put the officially best version of a solver into out/<slug>/."""
    name = json.loads((Path(state) / "best.json").read_text())[slug]["submission"]
    home = Path(out) / slug
    shutil.rmtree(home, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO((Path(state) / "submissions" / name / "algorithms.zip").read_bytes())) as z:
        z.extractall(out, [n for n in z.namelist() if n.startswith(f"{slug}/")])
    return name


def show(state):
    lines = []
    for r in records(state):
        x = r["result"] or {}
        lines.append(f"{r['id']} {r['at']} {r['note']}: {x.get('status')} score {x.get('score')} {x.get('error') or ''}")
        for p in x.get("problems", []):
            marks = ", ".join(f"{i['name']} ({i['set']}) {i['score'] if i['score'] is not None else i['error']}" for i in p["instances"])
            lines.append(f"  {p['slug']:16} {p['score']}  {marks}")
    return "\n".join(lines)


if __name__ == "__main__":
    try:
        print({"submit": submit, "update": update, "show": show}[sys.argv[1]](*sys.argv[2:]))
    except api.ApiError as e:
        sys.exit(str(e))
