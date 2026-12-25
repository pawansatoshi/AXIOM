"""Back up a campaign's small state folder to the owner's Google Drive through the gateway, and restore it.

backup.py save NAME FOLDER      save FOLDER if it changed since the last backup, then read it back
backup.py restore NAME FOLDER   put the newest backup of NAME into FOLDER

A backup is one finished gateway task whose checkpoint holds a compressed archive. Its number and hash are in the
gateway's shared memory under NAME-drive-backup. Use it only for state that may go to the owner's private Drive.
"""
import base64
import datetime
import hashlib
import io
import json
import lzma
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine import gateway  # noqa: E402

LIMIT = 950_000  # the gateway accepts one million bytes per request


def pack(folder):
    """The same files always give the same archive, so its hash shows whether anything changed."""
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w") as t:
        for f in sorted(Path(folder).rglob("*")):
            name = f.relative_to(folder)
            if f.is_file() and not f.is_symlink() and name.parts[0] != ".git":
                info = tarfile.TarInfo(name.as_posix())
                info.size = f.stat().st_size
                with f.open("rb") as data:
                    t.addfile(info, data)
    return lzma.compress(raw.getvalue(), preset=9)


def unpack(data, folder):
    dest = Path(folder).resolve()
    with tarfile.open(fileobj=io.BytesIO(lzma.decompress(data))) as t:
        if hasattr(tarfile, "data_filter"):
            t.extractall(dest, filter="data")  # refuses links and paths that leave the folder
        else:
            members = t.getmembers()
            for m in members:
                if not (m.isfile() or m.isdir()):
                    raise ValueError(f"refusing unsafe tar entry: {m.name!r}")
                target = (dest / m.name).resolve()
                if not target.is_relative_to(dest):
                    raise ValueError(f"refusing tar entry outside destination: {m.name!r}")
            t.extractall(dest, members=members)


def pointer(name):
    try:
        return json.loads(gateway.tool("memory_read", repeat=True, key=f"{name}-drive-backup")["value"])
    except gateway.GatewayError as e:
        if e.code == "not_found":
            return None
        raise


def fetch(task, sha):
    points = gateway.tool("task_get", repeat=True, id=task)["checkpoints"]
    data = base64.b64decode(next(p["state"]["archive"] for p in reversed(points) if "archive" in p["state"]))
    if hashlib.sha256(data).hexdigest() != sha:
        raise SystemExit("the backup in Drive is damaged")
    return data


def save(name, folder):
    data = pack(folder)
    sha, last = hashlib.sha256(data).hexdigest(), pointer(name)
    if last and last["sha256"] == sha:
        if fetch(last["task"], sha) != data:
            raise SystemExit("Drive returned something else than was saved")
        return f"unchanged and verified against the backup of {last['at']}"
    text = base64.b64encode(data).decode()
    if len(text) > LIMIT:
        raise SystemExit(f"the backup has {len(text)} bytes, more than the gateway accepts")
    at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    task = gateway.tool("task_create", repeat=True, kind="external", title=f"{name} backup {at[:16]}",
                        idempotency_key=f"{name}-backup-{sha}", max_attempts=10)
    if task.get("status") == "done":  # the state is back at one that was saved before
        if fetch(task["id"], sha) != data:
            raise SystemExit("Drive returned something else than was saved")
        gateway.tool("memory_save", repeat=True, key=f"{name}-drive-backup", value=json.dumps({"task": task["id"], "sha256": sha, "at": at}))
        return f"saved earlier and read back again, sha256 {sha}"
    task = task["id"]
    lease = gateway.tool("task_claim", id=task, lease_seconds=300)["lease"]
    gateway.tool("task_checkpoint", id=task, lease=lease, summary=f"{name} state, sha256 {sha}",
                 state={"sha256": sha, "archive": text})
    if fetch(task, sha) != data:
        raise SystemExit("Drive returned something else than was saved")
    gateway.tool("task_finish", id=task, lease=lease, ok=True, result="saved and read back")
    gateway.tool("memory_save", repeat=True, key=f"{name}-drive-backup", value=json.dumps({"task": task, "sha256": sha, "at": at}))
    return f"saved {len(data)} bytes to Drive and read them back, sha256 {sha}"


def restore(name, folder):
    last = pointer(name)
    if not last:
        raise SystemExit("there is no backup in Drive yet")
    unpack(fetch(last["task"], last["sha256"]), folder)
    return f"restored the backup of {last['at']}"


if __name__ == "__main__":
    print({"save": save, "restore": restore}[sys.argv[1]](sys.argv[2], Path(sys.argv[3])))
