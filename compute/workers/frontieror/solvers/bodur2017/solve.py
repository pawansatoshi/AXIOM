"""Stochastic capacitated facility location.

For a fixed set of facilities every scenario is a transportation problem, solved here by compiled shortest augmenting
paths, which also give customer prices u. For any prices the cost of a scenario is at least
    sum_j d_j u_j - sum_i x_i K_i(u),   K_i(u) = the best use of facility i's capacity at margins u_j - c_ij, y_ij <= d_j
which is the strongest Benders cut for these prices. One worker solves the master problem over such cuts, the other
improves facility sets directly. Both price sets the same way and tell each other about better ones.
"""
import os
import sys
import time

import numpy as np
from numba import njit

from optkit import main

BIG = 1e18
TRACE = os.environ.get("TRACE")


@njit(cache=False)
def transport(cap, c, d, y, u):
    """Cheapest shipping of demands d from capacities cap. Fills y with amounts and u with prices. Returns the cost."""
    F, J = c.shape
    room, W, by = cap.copy(), np.full((F, F), BIG), np.zeros((F, F), np.int64)
    who, count = np.zeros((F, J), np.int64), np.zeros(F, np.int64)
    for i in range(F):
        for j in range(J):
            y[i, j] = 0.0
    dist, prev = np.zeros(F), np.zeros(F, np.int64)
    fresh = np.zeros(F, np.bool_)
    cost = 0.0

    for j in range(J):
        left = d[j]
        while left > 1e-9:
            near = -1
            for i in range(F):
                if cap[i] > 0 and (near < 0 or c[i, j] < c[near, j]):
                    near = i
            if near < 0:
                return BIG
            if room[near] > 1e-9:
                q = min(left, room[near])
                if y[near, j] == 0.0:
                    who[near, count[near]] = j
                    count[near] += 1
                y[near, j] += q
                room[near] -= q
                left -= q
                fresh[near] = False
                continue
            for i in range(F):  # arcs out of a full facility: move one of its customers elsewhere
                dist[i], prev[i] = (c[i, j], -1) if cap[i] > 0 else (BIG, -1)
                if not fresh[i] and count[i]:
                    for k in range(F):
                        W[i, k] = BIG
                    for a in range(count[i]):
                        b = who[i, a]
                        for k in range(F):
                            v = c[k, b] - c[i, b]
                            if cap[k] > 0 and v < W[i, k]:
                                W[i, k], by[i, k] = v, b
                    fresh[i] = True
            for _ in range(F):
                moved = False
                for i in range(F):
                    if count[i] and dist[i] < BIG / 2 and room[i] <= 1e-9:
                        for k in range(F):
                            if k != i and dist[i] + W[i, k] < dist[k] - 1e-9:
                                dist[k], prev[k] = dist[i] + W[i, k], i
                                moved = True
                if not moved:
                    break
            end = -1
            for i in range(F):
                if room[i] > 1e-9 and (end < 0 or dist[i] < dist[end]):
                    end = i
            if end < 0:
                return BIG
            q, k = min(left, room[end]), end
            while prev[k] >= 0:
                q = min(q, y[prev[k], by[prev[k], k]])
                k = prev[k]
            k = end
            room[end] -= q
            while True:
                i = prev[k]
                b = j if i < 0 else by[i, k]
                if y[k, b] == 0.0:
                    who[k, count[k]] = b
                    count[k] += 1
                y[k, b] += q
                fresh[k] = False
                if i < 0:
                    break
                y[i, b] -= q
                if y[i, b] <= 1e-10:
                    y[i, b] = 0.0
                    for a in range(count[i]):
                        if who[i, a] == b:
                            count[i] -= 1
                            who[i, a] = who[i, count[i]]
                            break
                fresh[i] = False
                k = i
            left -= q
    for i in range(F):
        for a in range(count[i]):
            cost += y[i, who[i, a]] * c[i, who[i, a]]
    # prices: what one more unit at facility i costs until it finds room
    for i in range(F):
        dist[i] = 0.0 if room[i] > 1e-9 else BIG
    for _ in range(F):
        moved = False
        for i in range(F):
            if cap[i] <= 0 or room[i] > 1e-9:
                continue
            for a in range(count[i]):
                b = who[i, a]
                for k in range(F):
                    if cap[k] > 0 and dist[k] < BIG / 2:
                        v = c[k, b] - c[i, b] + dist[k]
                        if v < dist[i] - 1e-9:
                            dist[i] = v
                            moved = True
        if not moved:
            break
    for j in range(J):
        u[j] = BIG
        for i in range(F):
            if cap[i] > 0 and dist[i] < BIG / 2:
                u[j] = min(u[j], c[i, j] + dist[i])
        if u[j] > BIG / 2:
            u[j] = 0.0
    return cost


@njit(cache=False)
def price(open_, cap, c, dem, prob, group, ngroups, only, const, coef):
    """Expected shipping cost of the set, and one cut per group: cost >= const - coef @ x."""
    F, J = c.shape
    y, u = np.zeros((F, J)), np.zeros(J)
    use = cap * open_
    const[:], coef[:] = 0.0, 0.0
    total = 0.0
    margin, index = np.zeros(J), np.zeros(J, np.int64)
    for s in range(dem.shape[0]):
        if not only[s]:
            continue
        v = transport(use, c, dem[s], y, u)
        if v >= BIG / 2:
            return BIG
        total += prob[s] * v
        g = group[s]
        for j in range(J):
            const[g] += prob[s] * dem[s, j] * u[j]
        for i in range(F):
            m = 0
            for j in range(J):
                if u[j] - c[i, j] > 1e-12:
                    margin[m], index[m] = u[j] - c[i, j], j
                    m += 1
            left, k = cap[i], 0.0
            for a in range(m):  # selection sort: few margins are positive
                b = a
                for e in range(a + 1, m):
                    if margin[e] > margin[b]:
                        b = e
                margin[a], margin[b], index[a], index[b] = margin[b], margin[a], index[b], index[a]
                q = min(left, dem[s, index[a]])
                k += q * margin[a]
                left -= q
                if left <= 0:
                    break
            coef[g, i] += prob[s] * k
    return total


def prepare(d):
    fs, ss = sorted(d["facilities"], key=lambda f: f["id"]), sorted(d["scenarios"], key=lambda s: s["id"])
    p = {"f": np.array([f["opening_cost"] for f in fs], float), "cap": np.array([f["capacity"] for f in fs], float),
         "c": np.array(d["transportation_costs"], float), "dem": np.array([s["demands"] for s in ss], float),
         "prob": np.array([s["probability"] for s in ss], float), "facility": [f["id"] for f in fs], "scenario": [s["id"] for s in ss]}
    S = len(ss)
    p["G"] = min(20, S)
    p["group"] = np.argsort(np.argsort(p["dem"].sum(1))) * p["G"] // S
    p["need"] = p["dem"].sum(1).max()
    return p


def pricing(p):
    def run(x, only=None):
        const, coef = np.zeros(p["G"]), np.zeros((p["G"], len(p["f"])))
        S = len(p["prob"])
        cost = price(np.array(x, float), p["cap"], p["c"], p["dem"], p["prob"], p["group"], p["G"],
                     np.ones(S, np.bool_) if only is None else only, const, coef)
        return cost + float(p["f"] @ x), const, coef
    return run


def answer(p, x):
    F, J = p["c"].shape
    y, u, total, out = np.zeros((F, J)), np.zeros(J), float(p["f"] @ x), {}
    assert p["cap"] @ x >= p["need"] - 1e-6
    for s in range(len(p["prob"])):
        cost = transport(p["cap"] * x, p["c"], p["dem"][s], y, u)
        assert cost < BIG / 2 and np.all(y.sum(1) <= p["cap"] * x + 1e-7) and np.all(y.sum(0) >= p["dem"][s] - 1e-7)
        total += p["prob"][s] * cost
        rows = {}
        for i, j in np.argwhere(y > 0):
            rows.setdefault(str(p["facility"][i]), {})[str(j)] = float(y[i, j])
        out[str(p["scenario"][s])] = rows
    return total, {"objective_value": total, "open_facilities": [p["facility"][i] for i in range(F) if x[i] > 0.5],
                   "x": {str(p["facility"][i]): int(x[i] > 0.5) for i in range(F)}, "y": out}


def benders(p, report, deadline):
    import highspy
    F, G, pricer = len(p["f"]), p["G"], pricing(p)
    inf = highspy.kHighsInf
    h = highspy.Highs()
    h.silent()
    h.setOptionValue("threads", 1)
    h.addVars(F + G, np.zeros(F + G), np.r_[np.ones(F), np.full(G, inf)])
    ids = np.arange(F + G, dtype=np.int32)
    h.changeColsCost(F + G, ids, np.r_[p["f"], np.ones(G)])
    h.addRow(p["need"], inf, F, ids[:F], p["cap"])
    top, best = inf, np.ones(F)

    def cuts(const, coef, value=None):
        n = 0
        for g in range(G):
            if value is None or const[g] - coef[g] @ value[:F] > value[F + g] + 1e-6 * abs(const[g]):
                h.addRow(const[g], inf, F + 1, np.r_[ids[:F], F + g].astype(np.int32), np.r_[coef[g], 1.0])
                n += 1
        return n

    def offer(x):
        nonlocal top, best
        value, const, coef = pricer(x)
        if value < top - 1e-6:
            top, best = value, x
            report(value, x, state=x)
        return const, coef

    def listen():
        nonlocal top, best
        news = report.news()
        if news and news[0] < top - 1e-6:
            top, best = news[0], news[1]
            cuts(*pricer(best)[1:])

    cuts(*pricer(np.ones(F))[1:])
    # the relaxation, with points pulled towards the middle to steady the prices
    mid = np.ones(F)
    low = -inf
    stop = time.time() + 0.35 * (deadline - time.time())
    turn, share = 0, 4  # a quarter of the groups at a time gives nearly as much per round as all of them
    while time.time() < stop:
        h.run()
        z = np.array(h.getSolution().col_value)
        low = h.getInfo().objective_function_value
        some = p["group"] % share == turn % share
        turn += 1
        at = 0.5 * mid + 0.5 * z[:F]
        if cuts(*pricer(at, some)[1:], z) == 0:
            value, const, coef = pricer(np.maximum(z[:F], 1e-7))
            if cuts(const, coef, z) == 0 or value - low < 1e-4 * abs(low):
                break
        mid = 0.7 * mid + 0.3 * z[:F]
    if TRACE:
        print(f"   {deadline - time.time():.1f}s left, relaxation {low:.2f}, best {top:.2f}, cuts {h.getNumRow()}, rounds {turn}", file=sys.stderr)
    x = (z[:F] > 0.5).astype(float)
    for i in np.argsort(-z[:F]):
        if p["cap"] @ x < p["need"]:
            x[i] = 1.0
    cuts(*offer(x))
    h.changeColsIntegrality(F, ids[:F], np.array([highspy.HighsVarType.kInteger] * F))
    while time.time() < deadline - 0.5:
        listen()
        h.setOptionValue("time_limit", h.getRunTime() + deadline - time.time() - 0.3)
        h.setOptionValue("mip_rel_gap", 1e-5)
        h.run()
        if h.getInfo().primal_solution_status != 2:
            break
        z = np.array(h.getSolution().col_value)
        low = h.getInfo().mip_dual_bound
        x = np.round(z[:F])
        n = cuts(*offer(x), np.r_[x, z[F:]])
        if TRACE:
            print(f"   {deadline - time.time():.1f}s left, bound {low:.2f}, best {top:.2f}, new cuts {n}", file=sys.stderr)
        if top - low <= 2e-5 * abs(top) or n == 0:
            report(top, best, final=True)
            return


def swaps(p, report, deadline):
    """Open, close and exchange facilities, screened on a sample of scenarios."""
    rng, pricer, F, S = np.random.default_rng(1), pricing(p), len(p["f"]), len(p["prob"])
    few, scale = np.zeros(S, np.bool_), 1.0

    def sample():
        nonlocal scale
        few[:] = False
        few[rng.choice(S, min(S, max(40, S // 30)), replace=False)] = True
        scale = 1 / p["prob"][few].sum()

    def rough(x):
        return (pricer(x, few)[0] - p["f"] @ x) * scale + p["f"] @ x
    sample()
    x = np.ones(F)
    guess = rough(x)
    while time.time() < deadline - 5:  # close facilities one by one, on the sample only
        options = []
        for i in np.flatnonzero(x > 0.5):
            y = x.copy()
            y[i] = 0
            if p["cap"] @ y >= p["need"]:
                options.append((rough(y), int(i)))
        options = sorted(o for o in options if o[0] < guess)
        if not options:
            break
        for _, i in options[:1 + len(options) // 6]:
            x[i] = 0
            if p["cap"] @ x < p["need"]:
                x[i] = 1
        guess = rough(x)
    best = pricer(x)[0]
    report(best, x, state=x)
    real, turn, quiet = best, 0, 0
    top = x.copy()
    while time.time() < deadline - 0.7:
        news = report.news()
        if news and news[0] < best - 1e-6:
            best, x = news[0], news[1].copy()
            top, guess, real, quiet = x.copy(), rough(x), best, 0
        moves = [(i,) for i in range(F)]
        on, off = np.flatnonzero(x > 0.5), np.flatnonzero(x < 0.5)
        if len(off):
            pairs = [(int(a), int(b)) for a in on for b in off]
            near = sorted(pairs, key=lambda ab: np.abs(p["c"][ab[0]] - p["c"][ab[1]]).sum() * rng.uniform(0.5, 1.5))
            moves += near[:60]
        scored = []
        for m in moves:
            if time.time() > deadline - 0.7:
                return
            y = x.copy()
            y[list(m)] = 1 - y[list(m)]
            if p["cap"] @ y >= p["need"]:
                scored.append((rough(y), m, y))
        scored.sort(key=lambda s: s[0])
        moved = False
        for r, m, y in scored[:10]:
            if r > guess + 0.002 * abs(guess):
                break
            v = pricer(y)[0]
            if v < real - 1e-6:
                x, guess, real, moved = y, r, v, True
                break
        turn += 1
        if moved:
            quiet = 0
            if real < best - 1e-6:
                best, top = real, x.copy()
                report(best, top, state=top)
        else:  # shake the best set
            quiet += 1
            x = top.copy()
            sample()
            if quiet % 3 == 0:
                for i in rng.choice(F, min(F, 2 + quiet // 9), replace=False):
                    x[i] = 1 - x[i]
                while p["cap"] @ x < p["need"]:
                    x[rng.integers(F)] = 1.0
            guess, real = rough(x), pricer(x)[0]


if __name__ == "__main__":
    main([benders, swaps], "min", prepare=prepare, finish=lambda p, x: answer(p, x)[1], margin=8.0)
