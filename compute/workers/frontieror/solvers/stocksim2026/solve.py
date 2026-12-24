"""Perishable replenishment on a demand tree.

Two workers anneal the order plan in compiled code: a change to an order only replays that product below that node.
A third improves the best plan with neighbourhoods of an exact model.

Selling as early as possible and oldest first is never worse, so the model may choose sales freely and the replay below,
which follows the official order of events, gives the same cost.
"""
import math
import os
import sys
import time
from collections import Counter

import numpy as np
from numba import njit

from intmodel import INF, Mip, lns
from optkit import main, spare

TRACE = os.environ.get("TRACE")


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
            if t < len(d.get("coming", ())):
                const[H - 1] += d["coming"][t][j]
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
                last = p["expire"] * d.get("end", 1) if t == T - 1 else 0
                sold, left = {}, []
                for k in range(H):
                    s = m.var(0, need)
                    left.append(m.var(0, d["cold_capacity"] / p["volume"], (p["expire"] if k == 0 else p["hold"] + last) * w))
                    sold[s] = 1
                    m.row({**{v: -c for v, c in before[k].items()}, s: 1, left[k]: 1}, const[k], const[k])
                miss = m.var(0, need, p["lost"] * w)
                m.row({**sold, miss: 1}, need, need)
                keep[edge, j] = left[1:]
        if "coming" in d:  # part of a tree whose past is given, and may already overfill the store
            room[m.var(0, INF, 10 * max(p["lost"] / p["volume"] for p in items) * 2 ** (T - t))] = -1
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


@njit(cache=False)
def follow(b, j, T, B, pack, vol, H, lead, hold, expire, lost, demand, reg, exp, start, spend, space, occ, cap):
    """Replay product j from node b down. Returns the change of (cost, weighted cold volume beyond the limit)."""
    change, over, first, width = 0, 0, b, 1
    x = np.zeros(H, np.int64)
    while first < B:
        for n in range(first, first + width):
            t = 0
            while (2 << t) - 1 <= n:
                t += 1
            for k in range(H):
                x[k] = start[n, j, k]
            got = exp[n, j]
            if t >= lead:
                a = n
                for _ in range(lead):
                    a = (a - 1) // 2
                got += reg[a, j]
            x[H - 1] += got * pack
            v = 0
            for k in range(H):
                v += x[k]
            v *= vol
            w = 1 << (T - 1 - t)
            old = max(0, occ[n] - cap)
            occ[n] += v - space[n, j]
            space[n, j] = v
            over += 2 * w * (max(0, occ[n] - cap) - old)
            cost = 0
            for e in range(2 * n, 2 * n + 2):
                need, stay = demand[e, j], 0
                for k in range(H):
                    s = min(need, x[k])
                    need -= s
                    if k == 0:
                        cost += (x[0] - s) * expire
                    else:
                        stay += x[k] - s
                        if e + 1 < B:
                            start[e + 1, j, k - 1] = x[k] - s
                cost += need * lost + stay * hold
                if t == T - 1:
                    cost += stay * expire
            change += w * cost - spend[n, j]
            spend[n, j] = w * cost
        first, width = 2 * first + 1, 2 * width
    return change, over


@njit(cache=False)
def orders(b, t, T, N, reg, exp, pack, vol, sup, pr, pe, low, fee, thr, reb, xfee, rcap, ecap):
    """Cost of the orders at one node, or -1 if they break a limit of that node."""
    rv, ev, cost, used = 0, 0, 0, False
    for j in range(N):
        r, e = reg[b, j], exp[b, j]
        if r < 0 or e < 0 or (0 < r < low[j]):
            return -1
        rv += r * pack[j] * vol[j]
        ev += e * pack[j] * vol[j]
        cost += r * pr[j] + e * pe[j]
        used |= e > 0
    if rv > rcap[t] or ev > ecap[t]:
        return -1
    for s in range(len(fee)):
        n = 0
        for j in range(N):
            if sup[j] == s:
                n += reg[b, j]
        if n:
            cost += fee[s] - (n * reb[s] if n >= thr[s] else 0)
    return (cost + (xfee if used else 0)) << (T - t)


@njit(cache=False)
def days_ok(b, B, N, exp, most):
    """Express days on every path through b."""
    up, a = 0, b
    while True:
        up += np.any(exp[a] > 0)
        if a == 0:
            break
        a = (a - 1) // 2
    if up > most:
        return False
    count, first, width = np.zeros(B, np.int64), b, 1
    count[b] = up
    while 2 * first + 1 < B:
        first, width = 2 * first + 1, 2 * width
        for n in range(first, first + width):
            count[n] = count[(n - 1) // 2] + np.any(exp[n] > 0)
            if count[n] > most:
                return False
    return True


@njit(cache=False)
def anneal(seed, iters, T, reg, exp, breg, bexp, best, hot, cold, first, pack, vol, H, lead, hold, expire, lost, demand, sup, pr, pe,
           low, fee, thr, reb, xfee, rcap, ecap, cap, most, power):
    np.random.seed(seed)
    B, N = reg.shape
    depth = np.zeros(B, np.int64)
    for b in range(1, B):
        depth[b] = depth[(b - 1) // 2] + 1
    start, spend, space, occ = np.zeros((B, N, first.shape[1]), np.int64), np.zeros((B, N), np.int64), np.zeros((B, N), np.int64), np.zeros(B, np.int64)
    pay = np.zeros(B, np.int64)
    cost, over = 0, 0
    for j in range(N):
        start[0, j] = first[j]
        c, o = follow(0, j, T, B, pack[j], vol[j], H[j], lead[j], hold[j], expire[j], lost[j], demand, reg, exp, start, spend, space, occ, cap)
        cost += c
        over += o
    for b in range(B):
        pay[b] = orders(b, depth[b], T, N, reg, exp, pack, vol, sup, pr, pe, low, fee, thr, reb, xfee, rcap, ecap)
        cost += pay[b]
    where, what, kind, was = np.zeros(4 * N, np.int64), np.zeros(4 * N, np.int64), np.zeros(4 * N, np.int64), np.zeros(4 * N, np.int64)
    unit = np.mean(pr / (pack * vol))
    share = 2.0 ** (-power * np.arange(T))
    accepted = 0
    for it in range(iters):
        temp = hot * (cold / hot) ** (it / iters)
        lam = unit * (0.1 + 3 * it / iters)
        n, u = 0, np.random.random()
        b, j = np.random.randint(B), np.random.randint(N)
        if np.random.random() < 0.3:  # nodes near the root matter most and are few
            b = np.random.randint(min(B, 1 << np.random.randint(1, T + 1)))
        step = 1 if np.random.random() < 0.7 else np.random.randint(2, 5)
        if np.random.random() < 0.5:
            step = -step
        old_r, old_e = reg[b, j], exp[b, j]
        can = depth[b] + lead[j] < T

        # each branch lists (node, product, 0 regular or 1 express, new amount)
        def_r = old_r + step
        if 0 < def_r < low[j]:
            def_r = low[j] if step > 0 else 0
        if u < 0.35:
            if can:
                where[0], what[0], kind[0], was[0] = b, j, 0, max(0, def_r)
                n = 1
        elif u < 0.55:
            where[0], what[0], kind[0], was[0] = b, j, 1, max(0, old_e + step)
            n = 1
        elif u < 0.65:  # one product gives its place to another
            k, i = np.random.randint(N), np.random.randint(2)
            if k != j and (i or (can and depth[b] + lead[k] < T)):
                have = exp[b, j] if i else reg[b, j]
                new = max(0, have - abs(step))
                if not i and new < low[j]:
                    new = 0
                gain = max(1, (have - new) * pack[j] * vol[j] // (pack[k] * vol[k]))
                more = (exp[b, k] if i else reg[b, k]) + gain
                if have:
                    where[0], what[0], kind[0], was[0] = b, j, i, new
                    where[1], what[1], kind[1], was[1] = b, k, i, more if i else max(more, low[k])
                    n = 2
        elif u < 0.75:  # move an order to the parent, the children or the sibling
            v = np.random.randint(3)
            if can and old_r:
                where[0], what[0], kind[0], was[0] = b, j, 0, 0
                n = 1
                if v == 0 and b:
                    a = (b - 1) // 2
                    where[1], what[1], kind[1], was[1] = a, j, 0, reg[a, j] + old_r
                    n = 2
                elif v == 1 and depth[b] + 1 + lead[j] < T:
                    for a in range(2 * b + 1, 2 * b + 3):
                        where[n], what[n], kind[n], was[n] = a, j, 0, reg[a, j] + old_r
                        n += 1
                elif v == 2 and b:
                    a = b + 1 if b % 2 else b - 1
                    where[1], what[1], kind[1], was[1] = a, j, 0, max(low[j], reg[a, j] + step)
                    n = 2
        elif u < 0.83:  # regular here against express on arrival, on one of the paths
            if can:
                a = b
                for _ in range(lead[j]):
                    a = 2 * a + 1 + np.random.randint(2)
                where[0], what[0], kind[0], was[0] = b, j, 0, max(0, def_r)
                where[1], what[1], kind[1], was[1] = a, j, 1, max(0, exp[a, j] - step)
                n = 2
        elif u < 0.89:  # an order moves within the node between the two modes
            if can:
                where[0], what[0], kind[0], was[0] = b, j, 0, max(0, def_r)
                where[1], what[1], kind[1], was[1] = b, j, 1, max(0, old_e - step)
                n = 2
        elif u < 0.95:  # drop all express, or all of a supplier, at this node
            i = np.random.randint(2)
            for k in range(N):
                if i and exp[b, k] or (not i and sup[k] == sup[j] and reg[b, k]):
                    where[n], what[n], kind[n], was[n] = b, k, i, 0
                    n += 1
        else:  # two products together, to reach a threshold or share a fee
            k = np.random.randint(N)
            if can and k != j and depth[b] + lead[k] < T:
                where[0], what[0], kind[0], was[0] = b, j, 0, max(0, def_r)
                more = reg[b, k] + step
                where[1], what[1], kind[1], was[1] = b, k, 0, max(0, more) if more >= low[k] or step < 0 and more <= 0 else (low[k] if step > 0 else 0)
                n = 2
        if n == 0:
            continue
        same, express = True, False
        for i in range(n):
            m = exp if kind[i] else reg
            now = m[where[i], what[i]]
            same &= now == was[i]
            express |= kind[i] == 1 and now == 0 and was[i] > 0
            m[where[i], what[i]], was[i] = was[i], now
        top = where[0]
        for i in range(1, n):
            top = min(top, where[i])
        good, dc, do = not same, 0, 0
        for i in range(n):
            if good and (i == 0 or where[i] != where[i - 1]):
                c = orders(where[i], depth[where[i]], T, N, reg, exp, pack, vol, sup, pr, pe, low, fee, thr, reb, xfee, rcap, ecap)
                if c < 0:
                    good = False
                dc += c - pay[where[i]]
        if good and express:
            for i in range(n):
                if kind[i] == 1 and good:
                    good = days_ok(where[i], B, N, exp, most)
        ran = False
        if good:
            ran = True
            for i in range(n):
                k = what[i]
                c, o = follow(where[i], k, T, B, pack[k], vol[k], H[k], lead[k], hold[k], expire[k], lost[k], demand, reg, exp, start, spend, space, occ, cap)
                dc += c
                do += o
            d = dc + lam * do
            good = d <= 0 or np.random.random() < math.exp(-d / (temp * share[depth[top]]))
        if good:
            accepted += 1
            cost += dc
            over += do
            for i in range(n):
                a = where[i]
                pay[a] = orders(a, depth[a], T, N, reg, exp, pack, vol, sup, pr, pe, low, fee, thr, reb, xfee, rcap, ecap)
            if over == 0 and cost < best:
                best = cost
                breg[:], bexp[:] = reg, exp
        else:
            for i in range(n - 1, -1, -1):
                (exp if kind[i] else reg)[where[i], what[i]] = was[i]
            if ran:
                for i in range(n):
                    k = what[i]
                    follow(where[i], k, T, B, pack[k], vol[k], H[k], lead[k], hold[k], expire[k], lost[k], demand, reg, exp, start, spend, space, occ, cap)
    return best


def relaxed(d, limit):
    """Orders of the relaxation as an array (mode, node, product), or None."""
    m, reg, exp = build(d)
    h = m.highs(relaxed=True)
    for k, v in {"threads": 1, "solver": "ipm", "run_crossover": "off", "time_limit": max(0.1, limit)}.items():
        h.setOptionValue(k, v)
    h.run()
    x = np.array(h.getSolution().col_value)
    if h.getInfo().primal_solution_status != 2:
        return None
    part = np.zeros((2, 2 ** d["days"] - 1, len(d["items"])))
    for out, vs in zip(part, (reg, exp)):
        for k, v in vs.items():
            out[k] = x[v]
    return part


def whole(d, part, up, quota):
    """Round orders. Every limit of a single node holds afterwards; the cold store may overflow."""
    items = d["items"]
    n = part.shape[1]
    room = np.array([p["pack"] * p["volume"] for p in items])
    low = np.array([p["minimum"] for p in items])
    out = np.floor(part + up).astype(np.int64)
    few = out[0] < low
    out[0][few] = np.where(part[0] >= low * (1 - up), low, 0)[few]
    for mode, name in enumerate(("regular_capacity", "express_capacity")):
        cap = np.array([d[name][day(b)] for b in range(n)])
        for b in np.flatnonzero(out[mode] @ room > cap):
            for j in np.argsort(part[mode, b] - out[mode, b]):
                least = low[j] if mode == 0 else 0
                while out[mode, b] @ room > cap[b] and out[mode, b, j]:
                    out[mode, b, j] = out[mode, b, j] - 1 if out[mode, b, j] > least else 0
    used = np.zeros((n, 1), np.int64)  # express where it is used most, within the days that every path allows
    for b in np.argsort(-(part[1] * room).sum(1), kind="stable"):
        if out[1, b].any():
            used[b] = 1
            if not days_ok(b, n, 1, used, quota):
                used[b] = 0
    out[1][used[:, 0] == 0] = 0
    return out


def rolling(d, deadline, up=0.5, step=2, level=None, plan=None, speed=None):
    """Plan the first days with a look ahead, round them, and go on below every node that they lead to.

    How far to look follows from the time: the work is about proportional to the number of nodes of all relaxations.
    With level and plan, only the parts below the nodes of level are planned again.
    """
    T, items = d["days"], d["items"]
    B, N = 2 ** T - 1, len(items)
    plan = np.zeros((2, B, N), np.int64) if plan is None else plan.copy()
    speed = [1e-3 * N] if speed is None else speed  # seconds per node, corrected as we go
    level = level or [(0, [p["initial"] for p in items], [], d["express_days"])]
    t = day(level[0][0])
    while t < T:
        ahead = T - t
        while ahead > step:  # this level and what must still follow, each with its own look ahead of at least step + 1
            now = len(level) * speed[0] * 2 ** (1.25 * ahead)
            if now <= 0.5 * (deadline - time.time()):
                break
            ahead -= 1
        after = []
        for i, (root, lots, coming, quota) in enumerate(level):
            sub = dict(d, days=ahead, items=[dict(p, initial=x) for p, x in zip(items, lots)], coming=coming, express_days=quota,
                       regular_capacity=d["regular_capacity"][t:], express_capacity=d["express_capacity"][t:], end=1 if t + ahead == T else 0)
            # Nodes and demand rows of the part: row k of the part's day s starts at (root + 1) * 2 ** s - 1.
            nodes = [(root + 1) * 2 ** s - 1 + k for s in range(ahead) for k in range(2 ** s)]
            sub["demand"] = [d["demand"][e] for b in nodes for e in (2 * b, 2 * b + 1)]
            began = time.time()
            if began > deadline:
                return plan
            part = relaxed(sub, deadline - began)
            if part is None:
                return plan
            speed[0] = 0.5 * speed[0] + 0.5 * (time.time() - began) / 2 ** (1.25 * ahead)
            take = min(step, ahead)
            got = whole(sub, part[:, :2 ** take - 1], up, quota)
            for k in range(2 ** take - 1):
                plan[:, nodes[k]] = got[:, k]

            def follow_on(b, lots, coming, quota, s):
                if s == take:
                    if t + s < T:
                        after.append((nodes[b] if b < len(nodes) else (root + 1) * 2 ** s - 1 + b - (2 ** s - 1), lots, coming, quota))
                    return
                lots = [list(x) for x in lots]
                coming = [list(c) for c in coming] + [[0] * N for _ in range(6 + T - len(coming))]
                for j, p in enumerate(items):
                    coming[p["lead"]][j] += int(got[0, b, j]) * p["pack"]
                    lots[j][-1] += coming[0][j] + int(got[1, b, j]) * p["pack"]
                quota -= bool(got[1, b].any())
                for e in (2 * b, 2 * b + 1):
                    left = []
                    for j in range(N):
                        need, x = sub["demand"][e][j], list(lots[j])
                        for k in range(len(x)):
                            sold = min(need, x[k])
                            need -= sold
                            x[k] -= sold
                        left.append(x[1:] + [0])
                    follow_on(e + 1, left, coming[1:], quota, s + 1)
            follow_on(0, lots, coming, quota, 0)
        level = after
        t += min(step, ahead)
    return plan


def arrive(d, plan, b):
    """What a plan leads to at node b, before that day's orders: the entry of rolling's level."""
    items, path = d["items"], []
    while b:
        path.append(b - 1)  # the demand row that leads to b
        b = (b - 1) // 2
    lots, coming, quota, n = [list(p["initial"]) for p in items], [[0] * len(items) for _ in range(d["days"] + 8)], d["express_days"], 0
    for t, e in enumerate(reversed(path)):
        quota -= bool(plan[1, n].any())
        for j, p in enumerate(items):
            coming[t + p["lead"]][j] += int(plan[0, n, j]) * p["pack"]
            x, need = lots[j], d["demand"][e][j]
            x[-1] += coming[t][j] + int(plan[1, n, j]) * p["pack"]
            for k in range(len(x)):
                sold = min(need, x[k])
                need -= sold
                x[k] -= sold
            lots[j] = x[1:] + [0]
        n = e + 1
    return n, lots, coming[len(path):], quota


@njit(cache=False)
def fit(T, reg, exp, first, pack, vol, H, lead, hold, expire, lost, demand, low, cap):
    """Cut orders until the cold store never overflows. Less stock at a node never means more stock below it."""
    B, N = reg.shape
    start, spend, space, occ = np.zeros((B, N, first.shape[1]), np.int64), np.zeros((B, N), np.int64), np.zeros((B, N), np.int64), np.zeros(B, np.int64)
    for j in range(N):
        start[0, j] = first[j]
        follow(0, j, T, B, pack[j], vol[j], H[j], lead[j], hold[j], expire[j], lost[j], demand, reg, exp, start, spend, space, occ, cap)
    for b in range(B):
        at = b
        while occ[b] > cap:
            depth, big, j, src, mode = 0, 0, -1, -1, 0
            while (2 << depth) - 1 <= at:
                depth += 1
            for k in range(N):
                if exp[at, k] * pack[k] * vol[k] > big:
                    big, j, src, mode = exp[at, k] * pack[k] * vol[k], k, at, 1
                if depth >= lead[k]:
                    a = at
                    for _ in range(lead[k]):
                        a = (a - 1) // 2
                    if reg[a, k] * pack[k] * vol[k] > big:
                        big, j, src, mode = reg[a, k] * pack[k] * vol[k], k, a, 0
            if j < 0:
                if at == 0:
                    return False
                at = (at - 1) // 2
                continue
            if mode:
                exp[src, j] -= 1
            else:
                reg[src, j] = reg[src, j] - 1 if reg[src, j] > low[j] else 0
            follow(src, j, T, B, pack[j], vol[j], H[j], lead[j], hold[j], expire[j], lost[j], demand, reg, exp, start, spend, space, occ, cap)
    return True


def walk(seed, relax):
    def work(d, report, deadline):
        m, reg, exp = build(d)
        items, sup, T = d["items"], d["suppliers"], d["days"]
        B, N = 2 ** T - 1, len(items)

        def col(name, of=items):
            return np.array([p[name] for p in of], np.int64)
        H = np.array([len(p["initial"]) for p in items])
        first = np.zeros((N, H.max()), np.int64)
        for j, p in enumerate(items):
            first[j, :H[j]] = p["initial"]
        args = (first, col("pack"), col("volume"), H, col("lead"), col("hold"), col("expire"), col("lost"), np.array(d["demand"], np.int64),
                col("supplier"), col("regular"), col("express"), col("minimum"), col("fee", sup), col("threshold", sup), col("rebate", sup),
                d["express_fee"], np.array(d["regular_capacity"]), np.array(d["express_capacity"]), d["cold_capacity"], d["express_days"])
        R, E, bR, bE = (np.zeros((B, N), np.int64) for _ in range(4))
        zero = [[0] * N for _ in range(B)]
        top = replay(d, zero, zero)
        turn, iters, pace, rng, speed = 0, 0, 0, np.random.default_rng(seed), [1e-3 * N]
        rate = dict(zip(("even", "weighted", "again", "empty") if seed == 1 else ("weighted", "again", "even", "empty"), (4.0, 3.0, 2.0, 1.0 if seed == 1 else 0.0)))
        scale = float(np.mean(col("regular"))) * 2 ** T
        h = m.highs()

        def state():
            """The same plan as values of the exact model, for the other worker."""
            ids = np.array([*reg.values(), *exp.values()], np.int32)
            v = np.array([float(bR[k]) for k in reg] + [float(bE[k]) for k in exp])
            h.changeColsBounds(len(ids), ids, v, v)
            h.setOptionValue("time_limit", h.getRunTime() + 5)
            h.run()
            return np.array(h.getSolution().col_value) if h.getInfo().primal_solution_status == 2 else None

        def improve(plan):
            nonlocal top
            plan = plan.copy()
            if not fit(T, plan[0], plan[1], *args[:9], args[12], args[19]):
                return
            cost = replay(d, *plan.tolist())
            if cost is not None and cost < top:
                top = cost
                bR[:], bE[:] = plan
                report(cost, {"regular": bR.tolist(), "express": bE.tolist(), "objective_value": cost}, state=state())

        def again():
            """Plan random parts of the tree again, each in a second or two."""
            until = min(deadline - 1, time.time() + 5)
            while time.time() < until:
                small = max(2, min(T, int(np.log2(max(4, 1.0 / speed[0])) / 1.25)))  # days that a relaxation of a second covers
                t = int(rng.integers(0, max(1, T - 1)))
                t = max(t, T - small - 2, 0)
                b = 2 ** t - 1 + int(rng.integers(2 ** t))
                plan = np.stack((bR, bE))
                improve(rolling(d, min(until, time.time() + 2.5), rng.uniform(0.3, 0.7), int(rng.integers(1, 3)), [arrive(d, plan, b)], plan, speed))
        end = time.time() + 0.45 * (deadline - time.time())
        if relax == "whole" and len(m.integer) < 150000:
            part = relaxed(d, end - time.time())
            if part is not None:
                for up in (0.5, 0.4, 0.6, 0.3, 0.7, 0.15):
                    plan = whole(d, part, up, d["express_days"])
                    improve(plan)
                    plan[1] = 0
                    improve(plan)
        else:
            improve(rolling(d, end, 0.5 if relax == "rolling" else 0.4, speed=speed))
        if TRACE:
            print(f"  {deadline - time.time():5.1f}s left {relax} {top}", file=sys.stderr)
        while time.time() < deadline - 1:
            t0 = time.time()
            style = max(rate, key=rate.get)
            before = top
            if style == "again":
                again()
            else:
                # Equal heat everywhere mends plans of small trees; heat in proportion to a node's weight suits deep trees.
                power, hot = {"even": (0.0, 0.01), "weighted": (1.0, 0.1), "empty": (0.0, 0.3 if seed == 1 else 0.1)}[style]
                R[:], E[:] = (0, 0) if style == "empty" else (bR, bE)
                left = deadline - 1 - time.time()
                iters = int(max(1000, pace * min(0.9 * left, max(4, 0.4 * left)))) if pace else 2000  # few slow runs beat many
                best = anneal(seed * 1000 + turn, iters, T, R, E, bR, bE, top, scale * hot, scale * 0.001 * 0.1 ** (2 * power), *args, power)
                if best < top:
                    plan = bR.tolist(), bE.tolist()
                    cost = replay(d, *plan)
                    assert cost == best
                    top = best
                    report(cost, {"regular": plan[0], "express": plan[1], "objective_value": cost}, state=state())
            spent = time.time() - t0
            if style != "again" and (pace or turn):  # the first run also compiles
                pace = iters / max(spent, 0.01)
            if spent > 1:
                rate = {k: v * 1.5 for k, v in rate.items()}
                rate[style] = (before - top) / before / spent
            if TRACE:
                print(f"  {deadline - time.time():5.1f}s left {style} {before} to {top} after {iters}", file=sys.stderr)
            news = report.news()
            if news and news[0] < top:
                top = int(news[0])
                bR[:], bE[:] = 0, 0
                for out, vs in ((bR, reg), (bE, exp)):
                    for k, v in vs.items():
                        out[k] = int(round(news[1][v]))
            turn += 1
    work.__name__ = f"walk{seed}"
    return work


def nothing_fallback(d):
    zero = [[0] * len(d["items"]) for _ in range(2 ** d["days"] - 1)]
    return {"regular": zero, "express": zero, "objective_value": replay(d, zero, zero)}


if __name__ == "__main__":
    main([walk(1, "whole"), walk(2, "rolling"), spare(lns(build, decode, parts, nothing))], "min", nothing_fallback)
