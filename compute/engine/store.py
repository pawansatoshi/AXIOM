"""Durable project state on a plain folder: atomic JSON, append-only history, leases, checksummed checkpoints."""
import contextlib
import hashlib
import json
import os
import shutil
import socket
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def write_json(path, value):
    """Readers see the old file or the new one, never a partial file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(value, f, indent=2, sort_keys=True)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        with contextlib.suppress(FileNotFoundError):
            tmp.unlink()


def read_json(path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


class Busy(RuntimeError):
    pass


@contextlib.contextmanager
def lease(path, ttl=300, wait=10):
    """Exclusive lease by atomic mkdir. A lease older than its ttl was abandoned and is taken over."""
    path, token, deadline = Path(path), uuid.uuid4().hex, time.time() + wait
    path.parent.mkdir(parents=True, exist_ok=True)
    while True:
        try:
            path.mkdir()
            break
        except FileExistsError:
            owner = read_json(path / "owner.json")
            try:
                expires = owner["expires"] if owner else path.stat().st_mtime + ttl
            except FileNotFoundError:
                continue
            if time.time() > expires:
                # Renaming is atomic, so only one contender can clear a stale lease.
                stale = path.with_name(f".{path.name}.{token}.stale")
                with contextlib.suppress(FileNotFoundError):
                    path.rename(stale)
                    shutil.rmtree(stale, ignore_errors=True)
            elif time.time() > deadline:
                raise Busy(f"{path.name} is held by {owner}")
            else:
                time.sleep(0.05)
    write_json(path / "owner.json", {"token": token, "host": socket.gethostname(),
                                     "pid": os.getpid(), "expires": time.time() + ttl})
    try:
        yield
    finally:
        if (read_json(path / "owner.json") or {}).get("token") == token:
            shutil.rmtree(path, ignore_errors=True)


class Project:
    """One isolated project folder. Every write stays inside it."""

    def __init__(self, root, name):
        if not isinstance(name, str) or not name or name.startswith((".", "_")) or "/" in name or "\\" in name or ":" in name or Path(name).name != name:
            raise ValueError(f"bad project name {name!r}")
        self.name, self.dir = name, Path(root) / name

    def path(self, *parts):
        p = self.dir.joinpath(*parts)
        if not p.resolve().is_relative_to(self.dir.resolve()):
            raise ValueError("path leaves the project folder")
        return p

    def lock(self, name="state", **kw):
        return lease(self.path(".locks", name), **kw)

    def log(self, event, **fields):
        """Append one experiment record."""
        row = json.dumps({"at": now(), "event": event, **fields}, sort_keys=True)
        with self.lock("history"), open(self.path("EXPERIMENT_HISTORY.jsonl"), "a", encoding="utf-8") as f:
            f.write(row + "\n")
            f.flush()
            os.fsync(f.fileno())

    def history(self):
        with contextlib.suppress(FileNotFoundError):
            return [json.loads(x) for x in self.path("EXPERIMENT_HISTORY.jsonl").read_text().splitlines()]
        return []

    def promote(self, campaign, candidate, verify, provenance):
        """Accept a candidate only if verify() passes and its score beats the saved best (lower is better)."""
        with self.lock("promote", ttl=900):
            best = read_json(self.path("BEST_RESULTS.json"), {})
            digest = sha256(candidate)
            score = verify(candidate)
            old = best.get(campaign)
            if old and score >= old["score"]:
                self.log("rejected", campaign=campaign, score=score, best=old["score"], sha256=digest)
                return False, old["score"]
            folder = self.path("Campaigns", campaign, "Checkpoints")
            folder.mkdir(parents=True, exist_ok=True)
            dest = folder / f"{score}-{digest[:12]}{Path(candidate).suffix}"
            tmp = dest.with_name(f".{dest.name}.tmp")
            shutil.copyfile(candidate, tmp)
            if sha256(tmp) != digest:
                raise OSError("checkpoint copy is corrupt")
            os.replace(tmp, dest)
            record = {"score": score, "sha256": digest, "at": now(), "provenance": provenance,
                      "file": str(dest.relative_to(self.dir)), "previous": old and old["file"]}
            best[campaign] = record
            write_json(self.path("BEST_RESULTS.json"), best)
            manifest = read_json(self.path("RECOVERY_MANIFEST.json"), {"checkpoints": []})
            manifest["checkpoints"].append({"campaign": campaign, **record})
            write_json(self.path("RECOVERY_MANIFEST.json"), manifest)
            self.log("promoted", campaign=campaign, score=score, sha256=digest, provenance=provenance)
            return True, score

    def recover(self, campaign):
        """Return the best checkpoint whose bytes still match, falling back to older ones."""
        rows = [r for r in read_json(self.path("RECOVERY_MANIFEST.json"), {"checkpoints": []})["checkpoints"]
                if r["campaign"] == campaign]
        for r in sorted(rows, key=lambda r: r["score"]):
            p = self.path(r["file"])
            if p.is_file() and sha256(p) == r["sha256"]:
                return p, r["score"]
        raise FileNotFoundError(f"no intact checkpoint for {campaign}")
