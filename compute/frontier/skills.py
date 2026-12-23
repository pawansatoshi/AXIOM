"""Skill registry: versioned manifests, a gated lifecycle, retrieval by relevance and measured success, and rollback.

Lifecycle, and what each step needs (`advance()` refuses anything else):
  proposed -> sandboxed   the skill's code or procedure ran in sandbox.run without network
  sandboxed -> tested     unit, held-out and adversarial tests passed, with counts
  tested -> reviewed      a reviewer who is not the author signed off
  reviewed -> promoted    a benchmark against the baseline at an equal budget showed a gain
  promoted -> retired     by monitor() after failures, or by hand; rollback() re-promotes the previous version
A downloaded skill or a prompt is data: it enters as `proposed` and has to pass every gate like any other.
"""
import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path

FIELDS = ("id", "version", "domain", "summary", "prerequisites", "inputs", "outputs", "tools", "permissions",
          "source", "license", "tests", "resources", "metric", "known_failures", "rollback", "models")
ORDER = ["proposed", "sandboxed", "tested", "reviewed", "promoted"]
WORD = re.compile(r"[a-z0-9]+")


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def check(manifest):
    """Why a manifest is not acceptable, or None."""
    missing = [f for f in FIELDS if f not in manifest]
    if missing:
        return "missing " + ", ".join(missing)
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,80}", manifest["id"]):
        return "bad id"
    if not re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"]):
        return "version must be MAJOR.MINOR.PATCH"
    if "network" in manifest["permissions"] and manifest["permissions"]["network"] not in ("none", "allowlist"):
        return "network must be none or an allowlist"
    if manifest["permissions"].get("secrets"):
        return "skills never receive secrets"
    return None


class Registry:
    """A catalog file of manifests plus a state file with each version's stage, evidence and usage."""

    def __init__(self, catalog, state):
        self.catalog, self.state_file = Path(catalog), Path(state)
        self.skills = {}
        for m in json.loads(self.catalog.read_text())["skills"]:
            if why := check(m):
                raise ValueError(f"{m.get('id')}: {why}")
            self.skills[(m["id"], m["version"])] = m
        self.state = json.loads(self.state_file.read_text()) if self.state_file.exists() else {}

    def _st(self, sid, version):
        return self.state.setdefault(f"{sid}@{version}", {"stage": "proposed", "events": [], "uses": 0, "wins": 0,
                                                           "failures": 0})

    def stage(self, sid, version):
        return self._st(sid, version)["stage"]

    def save(self):
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, indent=1, sort_keys=True) + "\n")
        tmp.replace(self.state_file)

    def advance(self, sid, version, to, **evidence):
        st, m = self._st(sid, version), self.skills[(sid, version)]
        if st["stage"] == "retired" or to not in ORDER or ORDER.index(to) != ORDER.index(st["stage"]) + 1:
            raise ValueError(f"cannot go from {st['stage']} to {to}")
        if to == "sandboxed" and evidence.get("network") != "namespace":
            raise ValueError("needs a sandbox run without network")
        if to == "tested":
            for kind in ("unit", "held_out", "adversarial"):
                r = evidence.get(kind)
                if not r or r.get("passed") != r.get("total") or not r.get("total"):
                    raise ValueError(f"{kind} tests must all pass")
        if to == "reviewed" and (not evidence.get("reviewer") or evidence["reviewer"] == m["source"].get("author")):
            raise ValueError("needs a reviewer who is not the author")
        if to == "promoted":
            b = evidence.get("benchmark") or {}
            if not b.get("equal_budget") or not b.get("run") or not b.get("gain", 0) > 0:
                raise ValueError("needs an equal-budget benchmark run with a positive gain")
        if to == "promoted":
            for key, other in self.state.items():
                if key.startswith(sid + "@") and other["stage"] == "promoted":
                    other["stage"] = "superseded"
                    other["events"].append({"at": _now(), "to": "superseded", "by": version})
        st["stage"] = to
        st["events"].append({"at": _now(), "to": to, "evidence": evidence})

    def record(self, sid, version, ok, won=False):
        st = self._st(sid, version)
        st["uses"] += 1
        st["wins"] += bool(won)
        st["failures"] += not ok

    def monitor(self, max_failure_rate=0.5, min_uses=10):
        """Retire promoted skills that fail too often in real use and bring back the previous version."""
        out = []
        for key, st in self.state.items():
            if st["stage"] == "promoted" and st["uses"] >= min_uses and st["failures"] / st["uses"] > max_failure_rate:
                sid, version = key.split("@")
                out.append((sid, version, self.rollback(sid, version, "failure rate in use")))
        return out

    def rollback(self, sid, version, why):
        st = self._st(sid, version)
        st["stage"] = "retired"
        st["events"].append({"at": _now(), "to": "retired", "why": why})
        older = sorted((k for k, s in self.state.items() if k.startswith(sid + "@") and s["stage"] == "superseded"),
                       key=lambda k: [int(x) for x in k.split("@")[1].split(".")])
        if not older:
            return None
        back = self.state[older[-1]]
        back["stage"] = "promoted"
        back["events"].append({"at": _now(), "to": "promoted", "why": f"rollback from {version}"})
        return older[-1].split("@")[1]

    def find(self, text, k=5, stages=("promoted",)):
        """Best skills for a task: word relevance times measured success (Laplace smoothed)."""
        docs = {key: set(WORD.findall(" ".join([m["id"], m["domain"], m["summary"], " ".join(m.get("keywords", []))]).lower()))
                for key, m in self.skills.items()}
        n = len(docs)
        df = {}
        for words in docs.values():
            for w in words:
                df[w] = df.get(w, 0) + 1
        query = set(WORD.findall(text.lower()))
        scored = []
        for key, words in docs.items():
            st = self._st(*key)
            if st["stage"] not in stages:
                continue
            rel = sum(math.log(1 + n / df[w]) for w in query & words)
            if rel <= 0:
                continue
            success = (st["wins"] + 1) / (st["uses"] + 2)
            scored.append((rel * success, key))
        return [self.skills[key] for _, key in sorted(scored, reverse=True)[:k]]

    def counts(self):
        out = {}
        for key in self.skills:
            s = self._st(*key)["stage"]
            out[s] = out.get(s, 0) + 1
        return out
