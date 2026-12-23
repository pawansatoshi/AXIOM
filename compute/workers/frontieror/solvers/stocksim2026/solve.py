"""Perishable replenishment on a demand tree: one exact model, solved whole and by neighbourhood search.

Selling as early as possible and oldest first is never worse, so the model may choose sales freely and the replay below,
which follows the official order of events, gives the same cost.
"""
from collections import Counter

import numpy as np

from mip import Mip, lns
from optkit import main


def day(b):
    return (b + 1).bit_length() - 1


def build(d):
    T, items, sup = d["days"], d["items"], d["suppliers"]
    N, B = len(items), 2 ** T - 1
    m = Mip()
    reg, exp, flag = {}, {}, {}
    urgent = []
    for b in range(B):
        t = day(b)
        w = 2 ** (T - t)
        rc, ec = d["regular_capacity"][t], d["express_capacity"][t]
        u = m.var(0, 1, d["express_fee"] * w, True)
        urgent.append(u)
        rv, ev, packs = {}, {}, [dict() for _ in sup]
        for j, p in enumerate(items):
            v = p["pack"] * p["volume"]
            most = d["cold_capacity"] // v
            top = min(rc // v, most)
            if t + p["lead"] < T and top >= max(1, p["minimum"]):
                r = reg[b, j] = m.var(0, top, p["regular"] * w, True)
                rv[r] = v
                packs[p["supplier"]][r] = top
                if p["minimum"] > 1:
                    z = flag[b, j] = m.var(0, 1, 0, True)
                    m.row({r: 1, z: -p["minimum"]}, 0)
                    m.row({r: 1, z: -top}, hi=0)
            top = min(ec // v, most)
            if top:
                e = exp[b, j] = m.var(0, top, p["express"] * w, True)
                ev[e] = v
                m.row({e: 1, u: -top}, hi=0)
        if rv:
            m.row(rv, hi=rc)
        if ev:
            m.row({**ev, u: -ec}, hi=0)
        for s, g in enumerate(packs):
            if not g:
                continue
            f = m.var(0, 1, sup[s]["fee"] * w, True)
            for r, top in g.items():
                m.row({r: 1, f: -top}, hi=0)
            most = min(sum(g.values()), max(rc // rv[r] for r in g))
            if sup[s]["rebate"] and most >= sup[s]["threshold"]:
                q, c = m.var(0, 1, 0, True), m.var(0, most, -sup[s]["rebate"] * w)
                m.row({**{r: -1 for r in g}, c: 1}, hi=0)
                m.row({c: 1, q: -most}, hi=0)
                m.row({**{r: 1 for r in g}, q: -sup[s]["threshold"]}, 0)
                m.row({q: 1, f: -1}, hi=0)
    for leaf in range(2 ** (T - 1) - 1, B):  # express days on every path
        path, b = [], leaf
        while True:
            path.append(b)
            if not b:
                break
            b = (b - 1) // 2
        if len(path) > d["express_days"]:
            m.row({urgent[b]: 1 for b in path}, hi=d["express_days"])
    # keep[edge, j][k]: units left overnight with k + 1 selling days to go
    keep = {}
    for b in range(B):
        t, room, base = day(b), {}, 0
        for j, p in enumerate(items):
            H = len(p["initial"])
            before = [Counter() for _ in range(H)]  # stock with k + 1 days left, as a sum of variables
            const = [0] * H
            for k in range(H):
                if b == 0:
                    const[k] += p["initial"][k]
                elif k < H - 1:
                    before[k][keep[b - 1, j][k]] += 1
            a = b
            for _ in range(p["lead"]):
                a = (a - 1) // 2 if a > 0 else -1
            if t >= p["lead"] and (a, j) in reg:
                before[H - 1][reg[a, j]] += p["pack"]
            if (b, j) in exp:
                before[H - 1][exp[b, j]] += p["pack"]
            for k in range(H):
                base += const[k] * p["volume"]
                for v, c in before[k].items():
                    room[v] = room.get(v, 0) + c * p["volume"]
            for edge in (2 * b, 2 * b + 1):
                w = 2 ** (T - 1 - t)
                need = d["demand"][edge][j]
                last = p["expire"] if t == T - 1 else 0
                sold, left = {}, []
                for k in range(H):
                    s = m.var(0, need)
                    left.append(m.var(0, d["cold_capacity"] / p["volume"], (p["expire"] if k == 0 else p["hold"] + last) * w))
                    sold[s] = 1
                    m.row({**{v: -c for v, c in before[k].items()}, s: 1, left[k]: 1}, const[k], const[k])
                miss = m.var(0, need, p["lost"] * w)
                m.row({**sold, miss: 1}, need, need)
                keep[edge, j] = left[1:]
        if room:
            m.row(room, hi=d["cold_capacity"] - base)
    return m, reg, exp


def replay(d, R, E):
    """The exact cost, or None if a rule is broken. A tree walk, written apart from the model above."""
    T, items = d["days"], d["items"]
    total = 0

    def visit(b, lots, coming, used):
        nonlocal total
        t = day(b)
        w = 2 ** (T - t)
        rv = ev = 0
        packs = Counter()
        coming = {k: list(v) for k, v in coming.items()}
        lots = [list(x) for x in lots]
        for j, p in enumerate(items):
            r, e = R[b][j], E[b][j]
            if r:
                if r < p["minimum"] or t + p["lead"] >= T:
                    return False
                rv += r * p["pack"] * p["volume"]
                packs[p["supplier"]] += r
                total += w * r * p["regular"]
                coming.setdefault(t + p["lead"], [0] * len(items))[j] += r * p["pack"]
            ev += e * p["pack"] * p["volume"]
            total += w * e * p["express"]
            lots[j][-1] += e * p["pack"]
        for s, n in packs.items():
            total += w * (d["suppliers"][s]["fee"] - (n * d["suppliers"][s]["rebate"] if n >= d["suppliers"][s]["threshold"] else 0))
        if any(E[b]):
            used += 1
            total += w * d["express_fee"]
        for j, q in enumerate(coming.pop(t, [0] * len(items))):
            lots[j][-1] += q
        if rv > d["regular_capacity"][t] or ev > d["express_capacity"][t] or used > d["express_days"] or \
                sum(sum(x) * p["volume"] for x, p in zip(lots, items)) > d["cold_capacity"]:
            return False
        for edge in (2 * b, 2 * b + 1):
            after = []
            for j, p in enumerate(items):
                need, x = d["demand"][edge][j], list(lots[j])
                for k in range(len(x)):
                    s = min(need, x[k])
                    need -= s
                    x[k] -= s
                total += w // 2 * (need * p["lost"] + x[0] * p["expire"] + sum(x[1:]) * p["hold"])
                if t == T - 1:
                    total += w // 2 * sum(x[1:]) * p["expire"]
                after.append(x[1:] + [0])
            if t < T - 1 and not visit(edge + 1, after, coming, used):
                return False
        return True
    return total if visit(0, [p["initial"] for p in items], {}, 0) else None


def decode(d, x, reg, exp):
    B, N = 2 ** d["days"] - 1, len(d["items"])
    R, E = ([[0] * N for _ in range(B)] for _ in range(2))
    for out, vs in ((R, reg), (E, exp)):
        for (b, j), v in vs.items():
            out[b][j] = int(round(x[v]))
    cost = replay(d, R, E)
    return None if cost is None else (cost, {"regular": R, "express": E, "objective_value": cost})


def nothing(d, m, reg, exp):
    """No orders at all: the rest of the model follows from solving it with every decision fixed at zero."""
    h = m.highs(relaxed=True)
    ints = np.flatnonzero(np.array(m.integer)).astype(np.int32)
    h.changeColsBounds(len(ints), ints, np.zeros(len(ints)), np.zeros(len(ints)))
    h.run()
    return np.array(h.getSolution().col_value)


def parts(d, m, extra, rng, sizes, x):
    """Free some products everywhere, or a few whole branches of the tree, or one stretch of days."""
    if not hasattr(m, "home"):
        reg, exp = extra
        m.home = {}
        ints, b, start = np.flatnonzero(np.array(m.integer)), 0, {}
        for (n, j), v in [*reg.items(), *exp.items()]:
            m.home[v] = n, j
        last = 0
        order = sorted(m.home)
        for v in ints:  # switches belong to the node of the next order variable or the previous one
            if v not in m.home:
                k = np.searchsorted(order, v)
                near = [order[i] for i in (k - 1, k) if 0 <= i < len(order)]
                m.home[v] = m.home[near[0]][0], -1
        for v in ints:
            if m.home[v][1] == -1:
                m.home[v] = m.home[v][0], -1
        m.B, m.N = 2 ** d["days"] - 1, len(d["items"])
    kind = int(rng.integers(3))
    size = sizes[kind]
    if kind == 0:
        some = set(rng.choice(m.N, max(1, int(np.ceil(size * m.N))), replace=False))
        return kind, [v for v, (b, j) in m.home.items() if j == -1 or j in some]
    if kind == 1:
        nodes = set()
        while len(nodes) < size * m.B:
            todo = [int(rng.integers(m.B))]
            while todo:
                b = todo.pop()
                if b < m.B and b not in nodes:
                    nodes.add(b)
                    todo += [2 * b + 1, 2 * b + 2]
        return kind, [v for v, (b, j) in m.home.items() if b in nodes]
    long = max(1, int(round(size * d["days"])))
    first = rng.integers(d["days"] - long + 1)
    some = set(rng.choice(m.N, max(1, int(np.ceil(min(1, 2 * size) * m.N))), replace=False))
    return kind, [v for v, (b, j) in m.home.items() if first <= day(b) < first + long and (j == -1 or j in some)]


def nothing_fallback(d):
    zero = [[0] * len(d["items"]) for _ in range(2 ** d["days"] - 1)]
    return {"regular": zero, "express": zero, "objective_value": replay(d, zero, zero)}


if __name__ == "__main__":
    main([lns(build, decode, parts, nothing, seed=1), lns(build, decode, parts, nothing, seed=2)], "min", nothing_fallback)
