"""Combine several valid programs for one puzzle into a shorter one.

Every value that any of the programs computes is a candidate, and so are some new values between them. CP-SAT picks the
fewest values that still reach every target, through any step between two candidates, and a scheduler fits them into the
registers. The model comes from the PARL research thread's solver/recomb. With a single program this is a strong
clean-up: it found 1% in programs that a peephole pass had already cleaned. It needs ortools.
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


def relations(goal, known):
    """Every single step that makes goal from two known values."""
    out = []
    for x in known:
        if x == goal:
            continue
        for op, a, b in (("+", x, goal - x), ("-", x, x - goal), ("*", x, goal // x if goal % x == 0 else 0),
                         ("/", x, x // goal if x % goal == 0 else 0)):
            if b in known and b != goal and (a <= b or op in "-/"):
                out.append((op, a, b, goal))
    return out


def middles(goals, known, limit, most, seed):
    """New values, one step from known ones, from which one more step makes a goal. Those that serve
    most goals first, in an order that changes with the seed."""
    serves = {}
    for z in goals:
        for x in known:
            if x == z:
                continue
            for m in (z - x, x - z, z + x, z * x, z // x if z % x == 0 else 0, x // z if x % z == 0 else 0):
                if 0 < m <= limit and m not in known:
                    serves.setdefault(m, set()).add(z)
    wanted = {m: len(z) for m, z in serves.items() if len(z) > 1}
    found, values = set(), sorted(known)
    for i, p in enumerate(values):
        for q in values[i:]:
            for m in (p + q, q - p, p * q, q // p if q % p == 0 else 0):
                if m in wanted:
                    found.add(m)
    rng = random.Random(seed)
    return sorted(sorted(found), key=lambda m: -wanted[m] * rng.random())[:most]


def choose(puzzle, programs, seconds, workers=1, seed=1, new=0):
    """The smallest acyclic set of steps CP-SAT finds, as {value: step}, or None."""
    from ortools.sat.python import cp_model
    start = set(puzzle["start"])
    traces = sorted((trace(puzzle, p) for p in programs), key=len)
    steps = sorted({s for t in traces for s in t if s[3] not in start})
    m = cp_model.CpModel()
    known = start | {s[3] for s in steps}
    extra = middles(known - start, known, puzzle["limit"], new, seed) if new else []
    known |= set(extra)
    steps = sorted({*steps, *(s for v in known - start for s in relations(v, known))})
    use = {v: m.new_bool_var("") for v in sorted({s[3] for s in steps})}
    size = len(traces[0])
    level = {v: m.new_int_var(1, size, "") for v in use}
    depth, first = {}, {}  # the shortest program, given to the solver as its starting point
    for s in traces[0]:
        if s[3] not in start and s[3] not in first:
            first[s[3]] = s
            depth[s[3]] = 1 + max(depth.get(s[1], 0), depth.get(s[2], 0))
    makers = {}
    for s in steps:
        y = m.new_bool_var("")
        makers.setdefault(s[3], []).append((y, s))
        m.add_hint(y, first.get(s[3]) == s)
        for u in {s[1], s[2]} - start:
            m.add_implication(y, use[u])
            m.add(level[s[3]] >= level[u] + 1).only_enforce_if(y)
    for v, x in use.items():
        # Exactly one producer for a selected value, none for an unused value.
        # Avoid redundant active edges and their unnecessary depth constraints.
        m.add(sum(y for y, _ in makers[v]) == x)
        m.add_hint(x, v in first)
        m.add_hint(level[v], depth.get(v, 1))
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


def in_order(puzzle, chosen, order):
    """Registers for the chosen steps when they follow the given order of values, each after what it needs. Or None."""
    line, done = [], set(puzzle["start"])

    def emit(v):
        todo = [v]
        while todo:
            u = todo[-1]
            missing = [w for w in chosen[u][1:3] if w not in done] if u not in done else []
            if missing:
                todo += missing
            else:
                todo.pop()
                if u not in done:
                    done.add(u)
                    line.append(u)
    for v in order:
        if v in chosen:
            emit(v)
    for v in chosen:
        emit(v)
    last = {}
    for t, v in enumerate(line):
        for u in chosen[v][1:3]:
            last[u] = t
    where = {}
    for i, v in enumerate(puzzle["start"]):
        where.setdefault(v, i)
    held = {where[v] for v in where if v in last}
    free = [r for r in range(puzzle["registers"]) if r not in held]
    prog = []
    for t, v in enumerate(line):
        op, a, b, _ = chosen[v]
        i, j = where[a], where[b]
        free += [where[u] for u in {a, b} if last[u] == t]
        if not free:
            return None
        where[v] = free.pop()
        prog.append([op, i, j, where[v]])
        if v not in last:
            free.append(where[v])
    return prog


def fit(puzzle, chosen, programs, seed=1):
    """A program from the chosen steps. An order close to a program that fitted usually fits as well."""
    for old in sorted(programs, key=len)[:3]:
        order = [s[3] for s in trace(puzzle, old)]
        goals = set(puzzle["targets"])
        for line in (order, [v for v in order if v in goals]):  # as before, or each value as late as possible
            if prog := in_order(puzzle, chosen, line):
                return prog
    return schedule(puzzle, chosen, seed=seed)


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


def recombine(puzzle, programs, seconds, workers=1, seed=1, new=0):
    chosen = choose(puzzle, programs, seconds, workers, seed, new)
    return fit(puzzle, chosen, programs, seed) if chosen else None
