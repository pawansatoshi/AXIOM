"""AXIOM's 31 logical roles: a master coordinator, six chiefs and 24 specialists, read from shared/roles.json.

shared/roles.json is the one list for the Google engine and for this package; the engine embeds it at build time.
A role is a duty and a set of tools, not a running process. `team()` picks only the roles a task needs: the fast
path uses two, a deep task adds the specialists its features call for, their chiefs, and independent verification.
Specialist knowledge comes from skill packs loaded on demand (skills.py), so the roles stay few and stable.
"""
import json
from pathlib import Path

FILE = Path(__file__).resolve().parents[2] / "shared" / "roles.json"
ROLES = json.loads(FILE.read_text(encoding="utf-8"))
CHIEFS = sorted(k for k, v in ROLES.items() if v["chief"] == "coordinator")
# The 20 role ids this package used before 2026-12-24, mapped to the role that covers each now.
LEGACY = {old: k for k, v in ROLES.items() for old in v["covers"]}

ALWAYS = ("coordinator", "verification")
FAST = ("cloud-compute", "verification")  # run deterministic work, then check it
NEEDS = {
    "research": ("scientific-research", "deep-research", "critical-analysis"),
    "math": ("mathematics", "critical-analysis"),
    "optimize": ("performance", "algorithms", "competition"),
    "code": ("coding", "testing", "security", "api-integration"),
    "external_data": ("compliance", "security"),
    "submission": ("compliance", "competition"),
    "long": ("cloud-compute", "cost-control", "scheduling", "recovery", "memory"),
    "multi_project": ("scheduling", "memory"),
    "ui": ("ui-ux", "testing"),
    "learning": ("self-learning", "memory"),
}


def team(features, deep=True):
    """Role ids for a task, in order: coordinator, the chiefs involved, specialists, verification last.

    features: a set of keys of NEEDS. The fast path leaves out everything optional.
    """
    if not deep:
        return list(FAST)
    specialists = []
    for f in sorted(features):
        for r in NEEDS.get(f, ()):
            if r not in specialists and r not in ALWAYS:
                specialists.append(r)
    chiefs = [c for c in CHIEFS if any(ROLES[s]["chief"] == c for s in specialists)]
    return ["coordinator", *chiefs, *specialists, "verification"]


def duty(role):
    return ROLES[LEGACY.get(role, role)]["duty"]
