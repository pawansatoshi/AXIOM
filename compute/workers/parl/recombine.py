"""Combine several valid programs for one puzzle into a shorter one.

Every value that any of the programs computes is a candidate. CP-SAT picks the fewest values that still reach every
target through steps the programs already contain, and a scheduler fits them into the registers. The method and the
model come from the PARL research thread's solver/recomb. It needs ortools.
"""
import random


def trace(puzzle, prog):
    """The (operation, left, right, value) steps of a valid program."""
    mem, out = dict(enumerate(puzzle["start"])), []
    for op, i, j, k in prog:
        a, b = mem[i], mem[j]
        mem[k] = {"+": a + b, "-": a - b, "*": a * b}[op] if op != "/" else a // b
        out.append((op, a, b, mem[k]))
    return out


def choose(puzzle, programs, seconds, workers=1, seed=1):
    """The smallest acyclic set of steps CP-SAT finds, as {value: step}, or None."""
    from ortools.sat.python import cp_model
    start = set(puzzle["start"])
    traces = sorted((trace(puzzle, p) for p in programs), key=len)
    steps = sorted({s for t in traces for s in t if s[3] not in start})
    m = cp_model.CpModel()
    use = {v: m.new_bool_var("") for v in sorted({s[3] for s in steps})}
    size = len(traces[0])
    level = {v: m.new_int_var(1, size, "") for v in use}
    known, first = {}, {}  # the shortest program, given to the solver as its starting point
    for s in traces[0]:
        if s[3] not in start and s[3] not in first:
            first[s[3]] = s
            known[s[3]] = 1 + max(known.get(s[1], 0), known.get(s[2], 0))
    makers = {}
    for s in steps:
        y = m.new_bool_var("")
        makers.setdefault(s[3], []).append((y, s))
        m.add_hint(y, first.get(s[3]) == s)
        for u in {s[1], s[2]} - start:
            m.add_implication(y, use[u])
            m.add(level[s[3]] >= level[u] + 1).only_enforce_if(y)
    for v, x in use.items():
        m.add_bool_or([y for y, _ in makers[v]] + [~x])
        m.add_hint(x, v in first)
        m.add_hint(level[v], known.get(v, 1))
    for t in set(puzzle["targets"]) - start:
        m.add(use[t] == 1)
    m.minimize(sum(use.values()))
    s = cp_model.CpSolver()
    s.parameters.max_time_in_seconds = seconds
    s.parameters.num_workers = workers
    s.parameters.random_seed = seed
    if s.solve(m) not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return None
    return {v: next(step for y, step in makers[v] if s.value(y)) for v, x in use.items() if s.value(x)}


def schedule(puzzle, chosen, tries=60, seed=1):
    """Order the chosen steps so that they fit into the registers, or None."""
    rng, start = random.Random(seed), puzzle["start"]
    users = {}
    for v, (_, a, b, _) in chosen.items():
        for u in {a, b}:
            users.setdefault(u, set()).add(v)
    for n in range(tries):
        where = {}
        for i, v in enumerate(start):
            where.setdefault(v, i)
        left = {u: set(w) for u, w in users.items()}
        held = {where[v] for v in where if left.get(v)}
        free = [r for r in range(puzzle["registers"]) if r not in held]
        waits = {v: len({a, b} - where.keys()) for v, (_, a, b, _) in chosen.items()}
        ready, prog = {v for v in chosen if not waits[v]}, []
        while ready:
            def score(v):
                _, a, b, _ = chosen[v]
                return sum(left[u] == {v} for u in {a, b}) - (v in users) + rng.random() * (0.9 if n else 0)
            v = max(sorted(ready), key=score)
            op, a, b, _ = chosen[v]
            i, j = where[a], where[b]
            for u in {a, b}:
                left[u].discard(v)
                if not left[u]:
                    free.append(where[u])
            if not free:
                break
            k = free.pop()
            prog.append([op, i, j, k])
            where[v] = k
            ready.discard(v)
            if v not in users:
                free.append(k)
            for w in users.get(v, ()):
                waits[w] -= 1
                if not waits[w]:
                    ready.add(w)
        if len(prog) == len(chosen):
            return prog
    return None


def recombine(puzzle, programs, seconds, workers=1, seed=1):
    chosen = choose(puzzle, programs, seconds, workers, seed)
    return schedule(puzzle, chosen, seed=seed) if chosen else None
