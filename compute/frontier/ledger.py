"""Verified knowledge ledger. Facts, hypotheses, experiment results and owner policy are kept apart.

Every entry is appended with the hash of the previous one, so later edits are detectable (`verify()`).
A hypothesis becomes a strategy only through `promote()`, which needs experiment entries that support it and an
independent verification, and a strategy can be withdrawn with `retract()`. Nothing is ever rewritten in place.
"""
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

KINDS = {"fact", "hypothesis", "experiment", "policy", "strategy", "retraction", "failure"}


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Ledger:
    def __init__(self, path, project):
        self.path, self.project = Path(path), project

    def entries(self):
        if not self.path.exists():
            return []
        return [json.loads(x) for x in self.path.read_text(encoding="utf-8").splitlines() if x.strip()]

    def add(self, kind, text, evidence=None, source=None, **fields):
        if kind not in KINDS:
            raise ValueError(f"unknown kind {kind}")
        if kind in ("fact", "experiment", "failure") and not (evidence or source):
            raise ValueError(f"a {kind} needs evidence or a source")
        rows = self.entries()
        prev = rows[-1]["hash"] if rows else ""
        row = {"n": len(rows) + 1, "at": _now(), "project": self.project, "kind": kind, "text": text,
               "evidence": evidence, "source": source, **fields, "prev": prev}
        row["hash"] = hashlib.sha256(json.dumps(row, sort_keys=True).encode()).hexdigest()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(json.dumps(row, sort_keys=True) + "\n")
            f.flush()
            os.fsync(f.fileno())
        return row["n"]

    def verify(self):
        prev = ""
        for row in self.entries():
            body = {k: v for k, v in row.items() if k != "hash"}
            if row["prev"] != prev or hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest() != row["hash"]:
                return False
            prev = row["hash"]
        return True

    def promote(self, hypothesis, experiments, verifier, text):
        """Turn hypothesis n into a strategy. Every experiment must support it and name its verifier."""
        rows = {r["n"]: r for r in self.entries()}
        h = rows.get(hypothesis)
        if not h or h["kind"] != "hypothesis":
            raise ValueError("not a hypothesis")
        found = [rows.get(n) for n in experiments]
        if not found or any(not e or e["kind"] != "experiment" or e.get("supports") != hypothesis for e in found):
            raise ValueError("promotion needs experiments that support this hypothesis")
        if any(not e.get("verified_by") for e in found):
            raise ValueError("every supporting experiment needs an independent verifier")
        return self.add("strategy", text, evidence=experiments, source=f"hypothesis {hypothesis}",
                        hypothesis=hypothesis, verifier=verifier)

    def retract(self, n, why):
        return self.add("retraction", why, evidence=[n], source="review", retracts=n)

    def current(self, kind):
        gone = {r["retracts"] for r in self.entries() if r["kind"] == "retraction"}
        return [r for r in self.entries() if r["kind"] == kind and r["n"] not in gone]
