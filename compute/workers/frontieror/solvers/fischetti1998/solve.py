"""Orienteering: a compiled search that destroys, overfills, shortens and refills the tour.

Each step removes some cities, inserts others by prize per extra minute beyond the time budget, repairs the tour with
2-opt and Or-opt, drops the least useful cities until it fits and fills the rest. Cities are 0..n-1 with depot 0.
"""
import math
import os
import sys
import time

import numpy as np
from numba import njit

from optkit import main

TRACE = os.environ.get("TRACE")


@njit(cache=False)
def improve(tour, m, D, near, pos, passes):
    """2-opt and Or-opt with neighbour lists until nothing improves. Returns the change in length."""
    gain = 0
    for a in range(len(pos)):
        pos[a] = -1
    for a in range(m):
        pos[tour[a]] = a
    for _ in range(passes):
        better = False
        for a in range(m):
            u, nu = tour[a], tour[(a + 1) % m]
            d0 = D[u, nu]
            for v in near[u]:
                if D[u, v] >= d0:
                    break
                b = pos[v]
                if b < 0:
                    continue
                nv = tour[(b + 1) % m]
                delta = D[u, v] + D[nu, nv] - d0 - D[v, nv]
                if delta < 0 and v != nu:
                    i, j = min(a, b) + 1, max(a, b)
                    while i < j:
                        tour[i], tour[j] = tour[j], tour[i]
                        pos[tour[i]], pos[tour[j]] = i, j
                        i += 1
                        j -= 1
                    gain += delta
                    better = True
                    break
        for a in range(1, m):  # move one city next to a near one
            u, p, q = tour[a], tour[a - 1], tour[(a + 1) % m]
            free = D[p, u] + D[u, q] - D[p, q]
            if free <= 0:
                continue
            for v in near[u]:
                if D[u, v] >= free:
                    break
                b = pos[v]
                if b < 0 or v == p:
                    continue
                w = tour[(b + 1) % m]
                if w == u:
                    continue
                delta = D[v, u] + D[u, w] - D[v, w] - free
                if delta < 0:
                    if a < b:
                        for i in range(a, b):
                            tour[i] = tour[i + 1]
                            pos[tour[i]] = i
                        tour[b] = u
                        pos[u] = b
                    else:
                        for i in range(a, b + 1, -1):
                            tour[i] = tour[i - 1]
                            pos[tour[i]] = i
                        tour[b + 1] = u
                        pos[u] = b + 1
                    gain += delta
                    better = True
                    break
        if not better:
            break
    return gain


@njit(cache=False)
def fill(tour, m, D, prize, inside, budget, used, power, noise, extra, at):
    """Insert cities by prize / extra length ** power while they fit."""
    n = len(prize)
    for u in range(n):
        if not inside[u]:
            extra[u] = 1 << 30
            for a in range(m):
                p, q = tour[a], tour[(a + 1) % m]
                d = D[p, u] + D[u, q] - D[p, q]
                if d < extra[u]:
                    extra[u], at[u] = d, p
    while True:
        best, pick = 0.0, -1
        for u in range(n):
            if not inside[u] and prize[u] > 0 and used + extra[u] <= budget:
                v = prize[u] / (extra[u] + 0.3) ** power
                if noise > 0:
                    v *= 1 + noise * np.random.random()
                if v > best:
                    best, pick = v, u
        if pick < 0:
            return m, used
        p = at[pick]
        a = 0
        while tour[a] != p:
            a += 1
        q = tour[(a + 1) % m]
        for i in range(m, a + 1, -1):
            tour[i] = tour[i - 1]
        tour[a + 1] = pick
        m += 1
        used += extra[pick]
        inside[pick] = True
        for u in range(n):
            if inside[u]:
                continue
            if at[u] == p:  # its edge may be gone
                extra[u] = 1 << 30
                for a in range(m):
                    x, y = tour[a], tour[(a + 1) % m]
                    d = D[x, u] + D[u, y] - D[x, y]
                    if d < extra[u]:
                        extra[u], at[u] = d, x
            else:
                d = D[p, u] + D[u, pick] - D[p, pick]
                if d < extra[u]:
                    extra[u], at[u] = d, p
                d = D[pick, u] + D[u, q] - D[pick, q]
                if d < extra[u]:
                    extra[u], at[u] = d, pick


@njit(cache=False)
def drop(tour, m, D, prize, inside, used, budget, noise):
    """Remove the cities with the least prize per minute saved until the tour fits."""
    while used > budget and m > 1:
        worst, pick = 1e18, -1
        for a in range(1, m):
            u, p, q = tour[a], tour[a - 1], tour[(a + 1) % m]
            s = D[p, u] + D[u, q] - D[p, q]
            if s >= 0:  # when nothing saves time, the cheapest city goes, which opens up the next ones
                v = prize[u] / (s if s else 1e-3) * (1 + noise * np.random.random())
                if v < worst:
                    worst, pick = v, a
        if pick < 0:
            break
        u, p, q = tour[pick], tour[pick - 1], tour[(pick + 1) % m]
        used -= D[p, u] + D[u, q] - D[p, q]
        inside[u] = False
        for a in range(pick, m - 1):
            tour[a] = tour[a + 1]
        m -= 1
    return m, used


@njit(cache=False)
def search(seed, iters, tour, m, best, bm, D, prize, near, T, hot, cold):
    np.random.seed(seed)
    n = len(prize)
    inside, pos = np.zeros(n, np.bool_), np.zeros(n, np.int64)
    extra, at = np.zeros(n, np.int64), np.zeros(n, np.int64)
    cur, cm = tour.copy(), m
    value = 0
    for a in range(m):
        value += prize[tour[a]]
    top = 0
    for a in range(bm):
        top += prize[best[a]]
    for it in range(iters):
        temp = hot * (cold / hot) ** (it / iters)
        m = cm
        for a in range(m):
            tour[a] = cur[a]
        for u in range(n):
            inside[u] = False
        for a in range(m):
            inside[tour[a]] = True
        k = np.random.randint(1, max(3, min(m, 5 + m // 6)))
        kind = np.random.randint(3)
        if m > 3 and kind < 2:
            if kind == 0:  # one stretch of the tour
                first = np.random.randint(1, m)
                for a in range(first, min(m, first + k)):
                    inside[tour[a]] = False
            else:  # cities near a random one
                c = np.random.randint(1, n)
                left = k
                for v in near[c]:
                    if left and v and inside[v] and np.random.random() < 0.7:
                        inside[v] = False
                        left -= 1
            b = 0
            for a in range(m):
                if inside[tour[a]]:
                    tour[b] = tour[a]
                    b += 1
            m = b
        used = 0
        for a in range(m):
            used += D[tour[a], tour[(a + 1) % m]]
        power, noise = 0.6 + 0.8 * np.random.random(), 0.8 * np.random.random()
        over = int(T * 0.12 * np.random.random()) if np.random.random() < 0.6 else 0
        m, used = fill(tour, m, D, prize, inside, T + over, used, power, noise, extra, at)
        used += improve(tour, m, D, near, pos, 5)
        m, used = drop(tour, m, D, prize, inside, used, T, 0.3 * np.random.random())
        used += improve(tour, m, D, near, pos, 5)
        m, used = fill(tour, m, D, prize, inside, T, used, 1.0, 0.0, extra, at)
        new = 0
        for a in range(m):
            new += prize[tour[a]]
        if m >= 3 and (new >= value or np.random.random() < math.exp((new - value) / temp)):
            value, cm = new, m
            for a in range(m):
                cur[a] = tour[a]
            if new > top:
                top, bm = new, m
                for a in range(m):
                    best[a] = tour[a]
    return bm


def prepare(d):
    n, depot = d["n"], d["depot"]
    names = [depot] + [int(c) for c in d["prizes"] if int(c) != depot]
    index = {c: i for i, c in enumerate(names)}
    D = np.zeros((n, n), np.int64)
    for key, t in d["travel_times"].items():
        a, b = key.strip("()").split(",")
        a, b = index[int(a)], index[int(b)]
        D[a, b] = D[b, a] = t
    prize = np.array([d["prizes"][str(c)] for c in names], np.int64)
    far = D + np.eye(n, dtype=np.int64) * (1 << 30)
    return {"n": n, "T": d["t0"], "names": names, "D": D, "prize": prize, "near": np.argsort(far, 1, kind="stable")[:, :min(n - 1, 60)]}


def answer(p, tour):
    D, names = p["D"], p["names"]
    assert tour[0] == 0 and len(set(tour)) == len(tour) >= 3
    assert sum(D[a, b] for a, b in zip(tour, [*tour[1:], 0])) <= p["T"]
    way = [names[a] for a in tour]
    value = int(sum(p["prize"][a] for a in tour))
    return value, {"objective_value": value, "visited_nodes": way, "tour": [*way, way[0]],
                   "edges": [[a, b] for a, b in zip(way, [*way[1:], way[0]])]}


def walk(seed):
    def work(p, report, deadline):
        D, prize, near = p["D"], p["prize"], p["near"]
        best, bm, iters, turn = np.zeros(p["n"] + 1, np.int64), 1, 60, 0
        top = 0
        while time.time() < deadline - 0.7:
            t0 = time.time()
            if turn % 3 == 2:
                tour, m = np.zeros(p["n"] + 1, np.int64), 1
            else:
                tour, m = best.copy(), bm
            bm = search(seed * 1000 + turn, iters, tour, m, best, bm, D, prize, near, p["T"], prize.mean() * 0.5, prize.mean() * 0.03)
            value = int(prize[best[:bm]].sum())
            if bm >= 3 and value > top:
                top = value
                report(*answer(p, [int(a) for a in best[:bm]]), state=best[:bm].copy())
            news = report.news()
            if news and news[0] > top:
                top, state = news
                best[:len(state)], bm = state, len(state)
            turn += 1
            spent = time.time() - t0
            iters = max(30, int(iters * min(4, min(8, (deadline - 0.6 - time.time()) * 0.9) / max(spent, 0.02))))
    work.__name__ = f"walk{seed}"
    return work


def cut(p, report, deadline):
    """Branch and cut: the linear relaxation with subtour cuts, priced over all edges, then whole-number solves on the
    edges that can still matter. Every solution is completed by the compiled search."""
    import highspy
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import breadth_first_order, connected_components, maximum_flow
    n, D, T, prize = p["n"], p["D"], p["T"], p["prize"]
    inf = highspy.kHighsInf
    top, bestway = 0, None

    def finish(way):
        """Let the compiled search repair and improve a tour, then report it."""
        nonlocal top, bestway
        tour, best = np.zeros(n + 1, np.int64), np.zeros(n + 1, np.int64)
        m = len(way)
        tour[:m] = way
        length = sum(D[a, b] for a, b in zip(way, [*way[1:], way[0]]))
        bm = 1
        if length <= T and m >= 3:
            best[:m], bm = way, m
        bm = search(1, 40, tour, m, best, bm, D, prize, p["near"], T, 0.5, 0.05)
        got = [int(a) for a in best[:bm]]
        value = int(prize[got].sum())
        if bm >= 3 and value > top:
            top, bestway = value, got
            report(*answer(p, got), state=best[:bm].copy())

    def listen():
        nonlocal top, bestway
        news = report.news()
        if news and news[0] > top:
            top, bestway = news[0], [int(a) for a in news[1]]

    k0 = min(10, n - 1)
    edges = sorted({(min(a, int(b)), max(a, int(b))) for a in range(n) for b in p["near"][a][:k0]} | {(0, b) for b in range(1, n)})
    cuts = []  # (cities, the city that must be connected)

    def lp(edges, whole=False):
        h = highspy.Highs()
        h.silent()
        h.setOptionValue("threads", 1)
        ea = np.array(edges)
        ne = len(ea)
        cost = np.r_[-prize.astype(float), np.zeros(ne)]
        low = np.zeros(n + ne)
        low[0] = 1
        h.addVars(n + ne, low, np.ones(n + ne))
        ids = np.arange(n + ne, dtype=np.int32)
        h.changeColsCost(n + ne, ids, cost)
        at = [[] for _ in range(n)]
        for i, (a, b) in enumerate(edges):
            at[a].append(n + i)
            at[b].append(n + i)
        for v in range(n):
            h.addRow(0, 0, len(at[v]) + 1, np.array(at[v] + [v], np.int32), np.array([1.0] * len(at[v]) + [-2.0]))
        h.addRow(-inf, T, ne, ids[n:], D[ea[:, 0], ea[:, 1]].astype(float))
        for S, v in cuts:
            add(h, ea, S, v)
        if whole:
            h.changeColsIntegrality(n + ne, ids, np.array([highspy.HighsVarType.kInteger] * (n + ne)))
        return h, ea

    def add(h, ea, S, v):
        cross = np.flatnonzero(S[ea[:, 0]] != S[ea[:, 1]]) + n
        h.addRow(0, inf, len(cross) + 1, np.r_[cross, v].astype(np.int32), np.r_[np.ones(len(cross)), -2.0])

    def separate(ea, x, flows=True):
        y, xe = x[:n], x[n:]
        use = xe > 1e-6
        a, b, w = ea[use, 0], ea[use, 1], xe[use]
        g = coo_matrix((np.r_[w, w], (np.r_[a, b], np.r_[b, a])), shape=(n, n)).tocsr()
        k, lab = connected_components(g)
        found = []
        for c in range(k):
            S = lab == c
            if c != lab[0] and y[S].max() > 1e-5:
                found.append((S, int(np.argmax(np.where(S, y, -1)))))
        if found or not flows:
            return found, lab
        G, seen = (g * 1e6).astype(np.int32), np.zeros(n, bool)
        for v in np.argsort(-y):
            v = int(v)
            if v == 0 or seen[v] or y[v] < 0.01:
                continue
            f = maximum_flow(G, 0, v)
            if f.flow_value < 2e6 * y[v] - 2e4:
                R = G - f.flow
                R.data[R.data < 3] = 0
                R.eliminate_zeros()
                S = np.ones(n, bool)
                S[breadth_first_order(R, 0, return_predecessors=False)] = False
                if S[v]:
                    found.append((S, int(np.argmax(np.where(S, y, -1)))))
                    seen |= S
            if len(found) >= 25:
                break
        return found, lab

    def components(ea, x):
        """The tour through the depot, followed by the other loops, as one order for the search to repair."""
        link = [[] for _ in range(n)]
        for (a, b), v in zip(ea, x[n:]):
            if v > 0.5:
                link[a].append(int(b))
                link[b].append(int(a))
        done, way = set(), []
        for s in [0, *(v for v in range(n) if x[v] > 0.5)]:
            v = s
            while v is not None and v not in done:
                done.add(v)
                way.append(v)
                v = next((w for w in link[v] if w not in done), None)
        return way

    # 1. the relaxation, with prices for edges that were left out
    stop = time.time() + 0.5 * (deadline - time.time())
    h, ea = lp(edges)
    bound, last = inf, []
    for turn in range(10000):
        h.run()
        s = h.getSolution()
        x, value = np.array(s.col_value), -h.getInfo().objective_function_value
        found, _ = separate(ea, x)
        last.append(value)
        slow = len(last) > 12 and last[-12] - value < 0.002 * max(1.0, value - top) + 0.05
        if found and not slow and time.time() < stop:
            for S, v in found:
                cuts.append((S, v))
                add(h, ea, S, v)
            continue
        dual = -np.array(s.row_dual)  # as for a maximum
        u, lam, w = dual[:n], dual[n], dual[n + 1:]
        M = np.array([S for S, _ in cuts], float).reshape(len(cuts), n)
        g = w @ M
        price = -(u[:, None] + u + lam * D + g[:, None] + g - 2 * (M.T * w) @ M)
        have = np.zeros((n, n), bool)
        have[ea[:, 0], ea[:, 1]] = have[ea[:, 1], ea[:, 0]] = True
        new = np.argwhere(np.triu((price > 1e-6) & ~have, 1))
        if len(new) and time.time() < stop:
            order = np.argsort(-price[new[:, 0], new[:, 1]])[:2000]
            edges = [*map(tuple, ea.tolist()), *((int(a), int(b)) for a, b in new[order])]
            h, ea = lp(edges)
            last = []
            continue
        bound = value if not len(new) else inf
        break
    listen()
    # 2. whole-number solves on edges whose price leaves room for a better tour
    y = x[:n]
    support = np.flatnonzero(x[n:] > 0.01)
    sub, size, tries = 1.0, 0.0, 0
    order = np.sort(price[np.triu(np.ones((n, n), bool), 1)])[::-1]
    width = float(-order[min(len(order) - 1, 3 * n)])
    while time.time() < deadline - 1.5:
        listen()
        gap = bound - top if bound < inf else 1e9
        limit = min(width, gap)
        keep = np.triu(price > -limit - 1e-6, 1)
        keep[ea[support, 0], ea[support, 1]] = True
        if bestway:
            for a, b in zip(bestway, [*bestway[1:], bestway[0]]):
                keep[min(a, b), max(a, b)] = True
        edges = [(int(a), int(b)) for a, b in np.argwhere(keep)]
        h, ea2 = lp(edges, True)
        full = limit >= gap - 1
        while time.time() < deadline - 1:
            left = deadline - time.time() - 0.7
            h.setOptionValue("time_limit", h.getRunTime() + min(left, 15))
            h.setOptionValue("mip_rel_gap", 1e-4)
            if bestway:
                start = np.zeros(n + len(ea2))
                start[bestway] = 1
                on = {(min(a, b), max(a, b)) for a, b in zip(bestway, [*bestway[1:], bestway[0]])}
                start[[n + i for i, e in enumerate(edges) if e in on]] = 1
                sol = highspy.HighsSolution()
                sol.col_value = start.tolist()
                h.setSolution(sol)
            h.run()
            if h.getInfo().primal_solution_status != 2:
                break
            x = np.array(h.getSolution().col_value)
            proven = h.getModelStatus() == highspy.HighsModelStatus.kOptimal
            finish(components(ea2, x))
            found, _ = separate(ea2, np.round(x), False)
            if TRACE:
                print(f"   bound {bound:.1f} top {top} edges {len(edges)} loops {len(found)} proven {proven}", file=sys.stderr)
            if not found:
                if proven and full and bestway and bound < inf:
                    report(*answer(p, bestway), final=True)
                    return
                break
            for S, v in found:
                cuts.append((S, v))
                add(h, ea2, S, v)
        width = width * 1.5 + 0.1


if __name__ == "__main__":
    main([cut, walk(1)], "max", prepare=prepare)
