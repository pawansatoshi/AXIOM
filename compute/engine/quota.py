"""Keep this repository inside the free GitHub Actions minutes. Prints ok, or why a job should pause.

quota.py LIMIT   counts this month's runs of the whole repository and compares them with LIMIT minutes

GitHub does not let a job read the real usage, so this is an estimate: every run rounded up to a minute, plus a third
for jobs that run in parallel. Other private repositories of the owner are not included, so LIMIT leaves room for them.
"""
import datetime
import json
import math
import os
import sys
import urllib.request


def estimate(runs):
    total = 0
    for r in runs:
        begin, end = (datetime.datetime.fromisoformat(r[k].replace("Z", "+00:00")) for k in ("run_started_at", "updated_at"))
        total += max(1, math.ceil((end - begin).total_seconds() / 60))
    return round(total * 4 / 3)


def month(repo, token):
    first, runs = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-01"), []
    for page in range(1, 11):  # GitHub returns at most 1,000 results
        req = urllib.request.Request(f"https://api.github.com/repos/{repo}/actions/runs?created=%3E%3D{first}"
                                     f"&per_page=100&page={page}", headers={"Authorization": f"Bearer {token}"})
        with urllib.request.urlopen(req, timeout=30) as r:
            got = json.load(r)["workflow_runs"]
        runs += got
        if len(got) < 100:
            return runs
    raise RuntimeError("Cannot establish free quota: GitHub run listing reached its 1000-result limit")


def main():
    limit = int(sys.argv[1])
    used = estimate(month(os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"]))
    ok = used < limit
    print(f"about {used} of {limit} minutes used this month: " + ("ok" if ok else "paused until next month"))
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a", encoding="utf-8") as f:
        f.write(f"ok={str(ok).lower()}\n")


if __name__ == "__main__":
    main()
