"""Client for the official FrontierOR API. Reads the token from FRONTIEROR_TOKEN and never prints it.

api.py whoami            team, track, stage, round and submissions left; no personal details
api.py sync FOLDER       problems, public instances and checkers of the open round, and the sandbox images
api.py submit FOLDER     send the packed algorithms; only with FRONTIEROR_AUTHORIZED=yes, which only the owner sets
api.py result ID         status and scores of a submission
"""
import io
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from pathlib import Path

BASE = "https://frontieror-challenge.com/api/v1"


class ApiError(RuntimeError):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):  # a redirect could carry the token to another host
        return None


_open = urllib.request.build_opener(_NoRedirect).open


def call(path, body=None, kind="application/json", tries=4):
    """The raw answer. Only reads are repeated, so a submission is never sent twice."""
    token = os.environ.get("FRONTIEROR_TOKEN", "").strip()
    if not token:
        raise ApiError("FRONTIEROR_TOKEN is not set")
    for n in range(tries):
        req = urllib.request.Request(BASE + path, body, {"Authorization": f"Bearer {token}", "User-Agent": "axiom-compute",
                                                         **({"Content-Type": kind} if body is not None else {})})
        try:
            with _open(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if body is None and (e.code >= 500 or e.code == 429) and n < tries - 1:
                time.sleep(5 * 2 ** n)
                continue
            try:
                why = json.loads(e.read()).get("error", "")
            except ValueError:
                why = ""
            raise ApiError(f"{path}: HTTP {e.code} {why}") from None
        except urllib.error.URLError as e:
            if body is not None or n == tries - 1:
                raise ApiError(f"{path}: {e.reason}") from None
            time.sleep(5 * 2 ** n)


def get(path):
    return json.loads(call(path))


def whoami():
    me = get("/me")
    return {"team": me["team"] and {k: me["team"][k] for k in ("name", "track")},
            **{k: me.get(k) for k in ("stage", "round", "submissions_left_today")}}


def sync(folder):
    """Save every problem as folder/<slug>/{problem.json, instances/*.json, checker/}. Returns what is there."""
    folder, found = Path(folder), {}
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "images.json").write_text(json.dumps(get("/images"), indent=1))
    for p in get("/problems"):
        slug = p["slug"]
        if Path(slug).name != slug or slug in (".", ".."):
            raise ApiError("unexpected problem name")
        home = folder / slug
        for d in ("instances", "checker"):
            (home / d).mkdir(parents=True, exist_ok=True)
        full = get(f"/problems/{slug}")
        (home / "problem.json").write_text(json.dumps(full, indent=1))
        if full.get("checker_archive"):
            with zipfile.ZipFile(io.BytesIO(call(f"/problems/{slug}/checker"))) as z:
                z.extractall(home / "checker")  # extractall removes absolute and parent paths
        elif full.get("checker"):
            (home / "checker" / "feasibility_check.py").write_text(full["checker"])
        rows = get(f"/problems/{slug}/instances")
        for i in rows:
            (home / "instances" / f"{Path(i['name']).name}.json").write_bytes(call(f"/problems/{slug}/instances/{i['id']}"))
        (home / "limits.json").write_text(json.dumps({Path(i["name"]).name: i["time_limit_s"] for i in rows}))
        found[slug] = {"objective": full["objective"], "checker": bool(full.get("checker") or full.get("checker_archive")),
                       "instances": [i["name"] for i in rows]}
    return found


def submit(folder):
    """Upload folder/<slug>/ for every problem of the round. This uses one of the few submissions of the day."""
    import bench
    if os.environ.get("FRONTIEROR_AUTHORIZED") != "yes":
        raise ApiError("not submitted: the owner has not authorized this submission")
    wanted = [p["slug"] for p in get("/problems")]
    missing = [s for s in wanted if not (Path(folder) / s / "solve.py").is_file()]
    extra = [d.name for d in Path(folder).iterdir() if d.name not in wanted]
    if missing or extra:
        raise ApiError(f"not submitted: missing {missing}, not in this round {extra}")
    if not (get("/me").get("submissions_left_today") or 0):
        raise ApiError("not submitted: no submission left today")
    mark, body = uuid.uuid4().hex, b""
    for name, value in {"docker_image": bench.IMAGE, "requirements": "\n".join(bench.requirements())}.items():
        body += f'--{mark}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()
    body += (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="submission.zip"\r\n'
             "Content-Type: application/zip\r\n\r\n").encode() + bench.archive(folder) + f"\r\n--{mark}--\r\n".encode()
    return json.loads(call("/main/submissions", body, f"multipart/form-data; boundary={mark}"))


def result(name):
    x = get(f"/submissions/{int(name) if name.isdigit() else uuid.UUID(name)}")
    return {**{k: x.get(k) for k in ("id", "status", "score", "error", "progress")}, "problems": [
        {"slug": p["slug"], "score": p["score"], "instances": [{k: i.get(k) for k in ("name", "set", "score", "error")}
                                                               for i in p.get("instances", [])]} for p in x.get("problems") or []]}


if __name__ == "__main__":
    commands = {"whoami": whoami, "sync": sync, "submit": submit, "result": result}
    try:
        print(json.dumps(commands[sys.argv[1]](*sys.argv[2:]), indent=1))
    except ApiError as e:
        sys.exit(str(e))
