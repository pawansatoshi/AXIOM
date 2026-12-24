"""Back up the PARL state to the owner's Google Drive and restore it, without Claude.

drive.py backup STATE    save STATE to Drive if it changed since the last backup
drive.py restore STATE   download the newest backup into STATE, check its hash and replay every program

A backup is one finished gateway task whose checkpoint holds a compressed archive. Its number and hash are kept in the
gateway's shared memory under POINTER. Older backups stay in the engine's checkpoints folder in Drive.
"""
import argparse
import base64
import datetime
import hashlib
import io
import json
import lzma
import sys
import tarfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parents[1]), str(HERE)]
from engine import gateway, kaggle  # noqa: E402
import campaign  # noqa: E402
import worker  # noqa: E402

POINTER = "parl-drive-backup"
STATE_FILES = ("best.csv", "history.jsonl", "research.json")
JOB_FILES = ("solve.cpp", "walk.cpp", "hubs.json")
LAB_FILES = ("lab-research.json", "lab-promoted.json", "lab-scoreboard.json")
LIMIT = 950_000  # the gateway accepts one million bytes per request


def pack(state):
    """The same files always give the same archive, so its hash shows whether anything changed."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w") as t:
        for f in [state / n for n in STATE_FILES + LAB_FILES] + [HERE / "job" / n for n in JOB_FILES]:
            if f.exists():
                data = f.read_bytes()
                info = tarfile.TarInfo(f.name)
                info.size = len(data)
                t.addfile(info, io.BytesIO(data))
    return lzma.compress(raw.getvalue(), preset=9)


def unpack(data, folder):
    folder.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(lzma.decompress(data))) as t:
        for m in t.getmembers():
            if m.name not in STATE_FILES + JOB_FILES + LAB_FILES or not m.isfile():
                raise ValueError("unexpected file in the backup")
            (folder / m.name).write_bytes(t.extractfile(m).read())


def pointer():
    try:
        return json.loads(gateway.tool("memory_read", repeat=True, key=POINTER)["value"])
    except gateway.GatewayError as e:
        if e.code == "not_found":
            return None
        raise


def backup(state):
    data = pack(state)
    sha = hashlib.sha256(data).hexdigest()
    last = pointer()
    if last and last["sha256"] == sha:
        return f"unchanged since the backup of {last['at']}"
    text = base64.b64encode(data).decode()
    if len(text) > LIMIT:
        raise SystemExit(f"the backup has {len(text)} bytes, more than the gateway accepts")
    at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    task = gateway.tool("task_create", repeat=True, kind="external", title=f"PARL backup {at[:16]}",
                        idempotency_key=f"parl-backup-{sha}", max_attempts=10)
    if task.get("status") == "done":  # the state is back at one that was saved before
        if fetch(task["id"], sha) != data:
            raise SystemExit("Drive returned something else than was saved")
        gateway.tool("memory_save", repeat=True, key=POINTER, value=json.dumps({"task": task["id"], "sha256": sha, "at": at}))
        return f"saved earlier and read back again, sha256 {sha}"
    task = task["id"]
    lease = gateway.tool("task_claim", id=task, lease_seconds=300)["lease"]
    gateway.tool("task_checkpoint", id=task, lease=lease, summary=f"PARL state, sha256 {sha}",
                 state={"sha256": sha, "archive": text})
    if fetch(task, sha) != data:
        raise SystemExit("Drive returned something else than was saved")
    gateway.tool("memory_save", repeat=True, key=POINTER, value=json.dumps({"task": task, "sha256": sha, "at": at}))
    gateway.tool("task_finish", id=task, lease=lease, ok=True, result="saved and read back")
    return f"saved {len(data)} bytes to Drive and read them back, sha256 {sha}"


def fetch(task, sha):
    points = gateway.tool("task_get", repeat=True, id=task)["checkpoints"]
    data = base64.b64decode(next(p["state"]["archive"] for p in reversed(points) if "archive" in p["state"]))
    if hashlib.sha256(data).hexdigest() != sha:
        raise SystemExit("the backup in Drive is damaged")
    return data


def restore(state):
    last = pointer()
    if not last:
        raise SystemExit("there is no backup in Drive yet")
    unpack(fetch(last["task"], last["sha256"]), state)
    puzzles_file = state / "puzzles.csv"
    puzzles_file.write_bytes(kaggle.competition_file("santa-2026", "puzzles.csv"))
    total = campaign.verifier(worker.load(puzzles_file))(state / "best.csv")
    puzzles_file.unlink()
    return f"restored the backup of {last['at']}, every program valid, total {total}"


def main():
    a = argparse.ArgumentParser()
    a.add_argument("cmd", choices=["backup", "restore"])
    a.add_argument("state", type=Path)
    a = a.parse_args()
    print({"backup": backup, "restore": restore}[a.cmd](a.state))


if __name__ == "__main__":
    main()
