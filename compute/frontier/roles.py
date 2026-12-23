"""The master orchestrator and 19 expert roles. A role is a prompt stance and a set of duties, not a running process.

Specialist knowledge comes from skill packs loaded on demand (skills.py), so roles stay few and stable.
`team()` picks the roles a task needs; routine tasks get the fast path with only an executor and a validator.
"""
ROLES = {
    "orchestrator": "Splits the goal into a dependency graph, assigns roles and budgets, and stops work that no longer pays.",
    "scientist": "States falsifiable hypotheses with predictions and designs the cheapest experiment that could refute them.",
    "mathematician": "Finds structure, invariants and lower bounds, and proves or disproves claims.",
    "strategist": "Ranks directions by expected gain per unit of cost and keeps a diverse portfolio.",
    "innovator": "Proposes approaches not tried yet, guided by the failure record.",
    "scholar": "Finds primary sources and prior results, with licences and provenance.",
    "architect": "Designs interfaces and data flow so that parts can be replaced and verified independently.",
    "engineer": "Writes the smallest correct implementation with tests.",
    "optimizer": "Tunes parameters and algorithms against the measured objective.",
    "simulator": "Builds synthetic and held-out cases that resemble the real workload without leaking it.",
    "executor": "Runs deterministic work within its budget and checkpoints it.",
    "validator": "Checks every result with an independent verifier; nothing unverified is promoted.",
    "critic": "Looks for bugs, leakage, cherry-picking and claims the evidence does not support.",
    "security": "Keeps credentials away from workers, sandboxes generated code and checks for injection.",
    "compliance": "Checks rules, licences, eligibility and data handling before any use or submission.",
    "memory": "Separates facts, hypotheses, results and owner policy, and keeps their provenance.",
    "infrastructure": "Places work on the free compute that fits it and keeps jobs recoverable.",
    "quota": "Counts usage against verified free limits and pauses before they run out.",
    "recovery": "Restores from intact checkpoints after a failure and records what happened.",
    "coordinator": "Hands work between agents and projects without leaking state across them.",
}

# Duties that every non-trivial task needs, plus the ones a task's features call for.
ALWAYS = ("orchestrator", "executor", "validator")
NEEDS = {
    "research": ("scientist", "scholar", "critic", "innovator"),
    "math": ("mathematician", "critic"),
    "optimize": ("optimizer", "simulator", "strategist"),
    "code": ("engineer", "architect", "critic", "security"),
    "external_data": ("compliance", "security"),
    "submission": ("compliance",),
    "long": ("infrastructure", "quota", "recovery", "memory"),
    "multi_project": ("coordinator", "memory"),
}


def team(features, deep=True):
    """Role ids for a task. features: a set of keys of NEEDS. The fast path leaves out everything optional."""
    if not deep:
        return ["executor", "validator"]
    out = list(ALWAYS)
    for f in sorted(features):
        for r in NEEDS.get(f, ()):
            if r not in out:
                out.append(r)
    return out
