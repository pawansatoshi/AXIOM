"""Persistent task queue. States: queued, running, done, failed. A job is claimed once until its lease lapses."""
import time
import math

from .store import now, read_json, write_json

MAX_ATTEMPTS = 3


class Queue:
    def __init__(self, project):
        self.p, self.file = project, project.path("TASK_QUEUE.json")

    def all(self):
        return read_json(self.file, {"jobs": {}})["jobs"]

    def _edit(self, fn):
        with self.p.lock("queue"):
            data = read_json(self.file, {"jobs": {}})
            out = fn(data["jobs"])
            write_json(self.file, data)
            return out

    def add(self, key, kind, value=1.0, cost=1.0, **params):
        """Adding the same key twice is a no-op, so planners can rerun safely."""
        if not math.isfinite(value) or not math.isfinite(cost) or cost <= 0:
            raise ValueError('job value must be finite and cost must be finite and positive')
        def fn(jobs):
            if key in jobs:
                return False
            jobs[key] = {"kind": kind, "params": params, "value": value, "cost": cost,
                         "state": "queued", "attempts": 0, "created": now()}
            return True
        return self._edit(fn)

    def claim(self, kind, worker, ttl):
        """Take the best value per cost. Jobs whose worker stopped sending heartbeats are retried."""
        if not math.isfinite(ttl) or ttl <= 0:
            raise ValueError("lease TTL must be finite and positive")
        def fn(jobs):
            t = time.time()
            for j in jobs.values():
                if j["state"] == "running" and j["lease_until"] <= t:
                    j["state"] = "queued" if j["attempts"] < MAX_ATTEMPTS else "failed"
                    j["note"] = "worker stopped sending heartbeats"
            ready = [(j["value"] / j["cost"], k) for k, j in jobs.items()
                     if j["state"] == "queued" and j["kind"] == kind and j.get("not_before", 0) <= t]
            if not ready:
                return None
            key = max(ready)[1]
            jobs[key].update(state="running", worker=worker, heartbeat=now(), lease_until=t + ttl,
                             attempts=jobs[key]["attempts"] + 1)
            return key, dict(jobs[key])
        return self._edit(fn)

    def _owned(self, jobs, key, worker):
        j = jobs[key]
        if j["state"] != "running" or j["worker"] != worker or j["lease_until"] <= time.time():
            raise RuntimeError(f"{worker} no longer owns {key}")
        return j

    def heartbeat(self, key, worker, ttl, **progress):
        if not math.isfinite(ttl) or ttl <= 0:
            raise ValueError("lease TTL must be finite and positive")
        self._edit(lambda jobs: self._owned(jobs, key, worker).update(
            heartbeat=now(), lease_until=time.time() + ttl, progress=progress))

    def finish(self, key, worker, ok, **result):
        self._edit(lambda jobs: self._owned(jobs, key, worker).update(
            state="done" if ok else "failed", finished=now(), result=result))

    def defer(self, key, worker, delay, **result):
        """Provider unavailability is not a failed attempt."""
        if not math.isfinite(delay) or delay < 0:
            raise ValueError("delay must be finite and nonnegative")
        def fn(jobs):
            j = self._owned(jobs, key, worker)
            j.update(state="queued", not_before=time.time() + delay,
                     attempts=max(0, j["attempts"] - 1), result=result)
        self._edit(fn)
