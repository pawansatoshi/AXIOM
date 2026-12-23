"""Unsplittable flow with rejection.

Two workers anneal in compiled code: a rejected commodity takes the cheapest path, those in its way are thrown out and
look for free paths elsewhere. A third generates paths from the relaxation and searches over them with an exact solver.
"""
import math
import time

import numpy as np
from numba import njit
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from intmodel import INF, Mip, lns
from optkit import main, spare


def build(d):
    """Paths from the relaxation, and more from randomly disturbed prices, so that whole solutions have a choice."""
    import highspy
    arcs, ks = d["network"]["arcs"], d["commodities"]["commodity_list"]
    ids = {v: i for i, v in enumerate(d["network"]["nodes"])}
    n, A = len(ids), len(arcs)
    a = np.array([ids[x["from_node"]] for x in arcs])
    b = np.array([ids[x["to_node"]] for x in arcs])
    cap = np.array([x["capacity"] for x in arcs], float)
    o, t = np.array([ids[k["origin"]] for k in ks]), np.array([ids[k["destination"]] for k in ks])
    q = np.array([k["demand"] for k in ks], float)
    worth = np.array([k["artificial_arc_cost"] for k in ks], float) * q
    h = highspy.Highs()
    h.silent()
    h.setOptionValue("threads", 1)
    for c in cap:
        h.addRow(-INF, c, 0, np.array([], np.int32), np.array([]))
    for _ in ks:
        h.addRow(-INF, 1, 0, np.array([], np.int32), np.array([]))
    paths, seen = [], set()

    def shortest(price, big):
        """For every commodity: price of its best path over arcs wide enough for it, and that path."""
        best = [None] * len(ks)
        for size in np.unique(q) if big else [0]:
            mine = np.flatnonzero(q == size) if big else np.arange(len(ks))
            wide = np.flatnonzero(cap >= size)
            order = wide[np.argsort(-price[wide], kind="stable")]  # of parallel arcs the cheapest is written last
            arc = {}
            for e in order:
                arc[a[e], b[e]] = e
            es = np.array(list(arc.values()), int)
            g = csr_matrix((price[es] + 1e-7, (a[es], b[es])), shape=(n, n))
            starts = np.unique(o[mine])
            dist, prev = dijkstra(g, indices=starts, return_predecessors=True)
            row = {s: i for i, s in enumerate(starts)}
            for k in mine:
                r = row[o[k]]
                if np.isfinite(dist[r, t[k]]):
                    way, v = [], t[k]
                    while v != o[k]:
                        way.append(arc[prev[r, v], v])
                        v = prev[r, v]
                    best[k] = dist[r, t[k]], tuple(way[::-1])
        return best

    def add(k, way):
        if (k, way) in seen:
            return
        seen.add((k, way))
        paths.append((k, way))
        rows = np.array([*way, A + k], np.int32)
        h.addCol(-worth[k], 0, INF, len(rows), rows, np.r_[np.full(len(way), q[k]), 1.0])

    big = q.max() > cap.min()
    for k, got in enumerate(shortest(np.ones(A), big)):
        if got:
            add(k, got[1])
    bound = -INF
    for _ in range(300):
        h.run()
        dual = np.array(h.getSolution().row_dual)
        price, spare = np.maximum(-dual[:A], 0), -dual[A:]
        before = len(paths)
        for k, got in enumerate(shortest(price, big)):
            if got and worth[k] - q[k] * got[0] - spare[k] > 1e-5 * max(1, worth[k]):
                add(k, got[1])
        if len(paths) == before:
            bound = float(worth.sum() + h.getInfo().objective_function_value)
            break
    rng = np.random.default_rng(1)
    for turn in range(100):
        noisy = price * rng.uniform(0.5, 1.5, A) + rng.exponential(0.02 + price.mean() * 0.1, A)
        for k, got in enumerate(shortest(noisy, big)):
            if got:
                add(k, got[1])
    return model(d, paths), paths, bound


def model(d, paths):
    arcs, ks = d["network"]["arcs"], d["commodities"]["commodity_list"]
    worth, cap = [k["artificial_arc_cost"] * k["demand"] for k in ks], [e["capacity"] for e in arcs]
    m = Mip()
    use, one = [[] for _ in arcs], [[] for _ in ks]
    for k, way in paths:
        v = m.var(0, 1, -worth[k], True)
        one[k].append((v, 1))
        for e in way:
            use[e].append((v, ks[k]["demand"]))
    for e in range(len(arcs)):
        if use[e]:
            m.row(use[e], hi=cap[e])
    for r in one:
        if r:
            m.row(r, hi=1)
    return m


def routing(x, paths, bound):
    return {k: p for v, (k, p) in enumerate(paths) if x[v] > 0.5}


def adopt(d, extra, way):
    """Another worker's routing in terms of the path model, which gets the paths it does not have yet."""
    paths, bound = extra
    known = set(paths)
    paths = paths + [i for i in way.items() if i not in known]
    return [float(way.get(k) == p) for k, p in paths], model(d, paths), paths, bound


def decode(d, x, paths, bound):
    return tell(d, routing(x, paths, bound))


def tell(d, way):
    """Check and write down a routing {commodity: arcs}."""
    arcs, ks = d["network"]["arcs"], d["commodities"]["commodity_list"]
    load = [0] * len(arcs)
    for k, p in way.items():
        for e in p:
            load[e] += ks[k]["demand"]
    if any(w > e["capacity"] for w, e in zip(load, arcs)):
        return None
    value = sum(c["demand"] * c["artificial_arc_cost"] for k, c in enumerate(ks) if k not in way)
    return value, {"objective_value": value, "commodities": [
        {"commodity_id": c["commodity_id"], "rejected": k not in way, "path_arcs": [
            {"from": arcs[e]["from_node"], "to": arcs[e]["to_node"], "arc_id": arcs[e]["arc_id"]} for e in way.get(k, ())]}
        for k, c in enumerate(ks)]}


def greedy(d, m, paths, bound):
    """Best revenue per use of scarce capacity first."""
    ks, left = d["commodities"]["commodity_list"], [e["capacity"] for e in d["network"]["arcs"]]
    x, done = np.zeros(len(paths)), set()
    for v in sorted(range(len(paths)), key=lambda v: -ks[paths[v][0]]["artificial_arc_cost"] / (1 + len(paths[v][1]))):
        k, way = paths[v]
        if k not in done and all(left[e] >= ks[k]["demand"] for e in way):
            done.add(k)
            x[v] = 1
            for e in way:
                left[e] -= ks[k]["demand"]
    return x


def parts(d, m, extra, rng, sizes, x):
    """Free the commodities that could share a few arcs, or any random ones."""
    paths, kind = extra[0], int(rng.integers(2))
    K = len(d["commodities"]["commodity_list"])
    want = max(3, sizes[kind] * K)
    if kind == 0:
        some = set(rng.choice(K, min(K, int(want)), replace=False))
    else:
        some = set()
        arcs = rng.permutation(len(d["network"]["arcs"]))
        for e in arcs:
            some |= {k for k, way in paths if e in way and rng.random() < 0.5}
            if len(some) >= want:
                break
    return kind, [v for v, (k, _) in enumerate(paths) if k in some]


@njit(cache=False)
def route(s, t, q, w, load, cap, head, to, arc, strict, dist, via, back, done):
    """Dijkstra from s to t. w is the price per arc and unit of overload. False if there is no way."""
    n = len(head) - 1
    for v in range(n):
        dist[v], done[v] = 1e18, False
    dist[s] = 0.0
    while True:
        u, d = -1, 1e17
        for v in range(n):
            if not done[v] and dist[v] < d:
                u, d = v, dist[v]
        if u < 0:
            return False
        if u == t:
            return True
        done[u] = True
        for e in range(head[u], head[u + 1]):
            a, v = arc[e], to[e]
            over = load[a] + q - cap[a]
            if q > cap[a] or (strict and over > 0) or done[v]:
                continue
            c = d + 0.02 + 0.05 * (load[a] + q) / cap[a] * w[a]
            if over > 0:
                c += over * w[a]
            if c < dist[v]:
                dist[v], via[v], back[v] = c, a, u


@njit(cache=False)
def anneal(seed, iters, way, size, bway, bsize, o, t, q, worth, cap, head, to, arc, hot, cold):
    np.random.seed(seed)
    K, A, n = len(o), len(cap), len(head) - 1
    load, w = np.zeros(A, np.int64), np.zeros(A)
    dist, via, back, done = np.zeros(n), np.zeros(n, np.int64), np.zeros(n, np.int64), np.zeros(n, np.bool_)
    cur, top = 0, 0
    for k in range(K):
        for i in range(size[k]):
            load[way[k, i]] += q[k]
        cur += 0 if size[k] else worth[k]
        top += 0 if bsize[k] else worth[k]
    log, lsize, lway = np.zeros(K, np.int64), np.zeros(K, np.int64), np.zeros_like(way)
    mark, out = np.zeros(K, np.bool_), np.zeros(K, np.int64)

    def put(k):
        m, v = 0, t[k]
        while v != o[k] and m < way.shape[1]:
            way[k, m] = via[v]
            m += 1
            v = back[v]
        if v != o[k]:
            return False
        size[k] = m
        for i in range(m):
            load[way[k, i]] += q[k]
        return True

    for it in range(iters):
        temp = hot * (cold / hot) ** (it / iters)
        changed, no, new = 0, 0, cur
        k = np.random.randint(K)
        if size[k] == 0 or np.random.random() < 0.8:
            for _i in range(3 * K):
                if size[k] == 0:
                    break
                k = np.random.randint(K)
        # remember k, then take it in (or out, if everything is served)
        mark[k] = True
        log[changed], lsize[changed], lway[changed] = k, size[k], way[k]
        changed += 1
        if size[k]:
            for i in range(size[k]):
                load[way[k, i]] -= q[k]
            size[k] = 0
            new += worth[k]
            out[no] = k
            no += 1
        else:
            for a in range(A):
                w[a] = np.random.random() ** 2 * 2 + 0.05
            if route(o[k], t[k], q[k], w, load, cap, head, to, arc, False, dist, via, back, done) and put(k):
                new -= worth[k]
                for i in range(size[k]):
                    a = way[k, i]
                    while load[a] > cap[a]:
                        pick, best = -1, 1e18
                        for h in range(K):
                            if size[h] and h != k:
                                for x in range(size[h]):
                                    if way[h, x] == a:
                                        over = load[a] - cap[a]
                                        v = (worth[h] + 0.3 * abs(q[h] - over)) * (0.3 + np.random.random())
                                        if v < best:
                                            pick, best = h, v
                                        break
                        if not mark[pick]:
                            mark[pick] = True
                            log[changed], lsize[changed], lway[changed] = pick, size[pick], way[pick]
                            changed += 1
                        for x in range(size[pick]):
                            load[way[pick, x]] -= q[pick]
                        size[pick] = 0
                        new += worth[pick]
                        out[no] = pick
                        no += 1
        for x in range(min(4, K - no)):  # others who were out may now fit
            h = np.random.randint(K)
            if size[h] == 0 and h != k:
                out[no] = h
                no += 1
        for a in range(A):
            w[a] = 1.0
        for x in range(no):  # most valuable first
            b = x
            for y in range(x + 1, no):
                if worth[out[y]] > worth[out[b]]:
                    b = y
            out[x], out[b] = out[b], out[x]
            h = out[x]
            if size[h] == 0 and route(o[h], t[h], q[h], w, load, cap, head, to, arc, True, dist, via, back, done):
                if not mark[h]:
                    mark[h] = True
                    log[changed], lsize[changed], lway[changed] = h, 0, way[h]
                    changed += 1
                if put(h):
                    new -= worth[h]
        for x in range(changed):
            mark[log[x]] = False
        if new <= cur or np.random.random() < math.exp((cur - new) / temp):
            cur = new
            if cur < top:
                top = cur
                bway[:], bsize[:] = way, size
        else:
            for x in range(changed):
                h = log[x]
                for i in range(size[h]):
                    load[way[h, i]] -= q[h]
                size[h] = 0
            for x in range(changed):
                h = log[x]
                size[h] = lsize[x]
                way[h] = lway[x]
                for i in range(size[h]):
                    load[way[h, i]] += q[h]
    return top


def walk(seed):
    def work(d, report, deadline):
        arcs, ks = d["network"]["arcs"], d["commodities"]["commodity_list"]
        ids = {v: i for i, v in enumerate(d["network"]["nodes"])}
        n, A, K = len(ids), len(arcs), len(ks)
        order = sorted(range(A), key=lambda e: ids[arcs[e]["from_node"]])
        head = np.zeros(n + 1, np.int64)
        for e in arcs:
            head[ids[e["from_node"]] + 1] += 1
        head = head.cumsum()
        to, arc = np.array([ids[arcs[e]["to_node"]] for e in order]), np.array(order)
        o, t, q = (np.array([f(k) for k in ks], np.int64) for f in (lambda k: ids[k["origin"]], lambda k: ids[k["destination"]],
                                                                   lambda k: k["demand"]))
        worth = np.array([k["demand"] * k["artificial_arc_cost"] for k in ks], np.int64)
        cap = np.array([e["capacity"] for e in arcs], np.int64)
        long = min(n, 40)
        way, bway, size, bsize = (np.zeros(s, np.int64) for s in ((K, long), (K, long), K, K))
        top, iters, turn, unit = int(worth.sum()), 500, 0, float(np.median(worth))
        while time.time() < deadline - 0.7:
            other = report.news()
            if other and other[0] < top:
                top = int(round(other[0]))
                bsize[:] = 0
                for k, p in other[1].items():
                    if len(p) <= long:
                        bsize[k] = len(p)
                        bway[k, :len(p)] = p[::-1]
            t0, warm = time.time(), turn % 3 != 0
            way[:], size[:] = (bway, bsize) if warm else (0, 0)
            best = anneal(seed * 1000 + turn, iters, way, size, bway, bsize, o, t, q, worth, cap, head, to, arc,
                          unit * (0.3 if warm else 1.0), unit * 0.03)
            if best < top:
                top = best
                mine = {k: tuple(int(e) for e in bway[k, :bsize[k]][::-1]) for k in range(K) if bsize[k]}
                report(*tell(d, mine), state=mine)
            turn += 1
            spent = time.time() - t0
            iters = max(200, int(iters * min(5, min(8, (deadline - 0.7 - time.time()) * 0.9) / max(spent, 0.02))))
    work.__name__ = f"walk{seed}"
    return work


def reject(d):
    ks = d["commodities"]["commodity_list"]
    return {"objective_value": sum(c["demand"] * c["artificial_arc_cost"] for c in ks),
            "commodities": [{"commodity_id": c["commodity_id"], "rejected": True, "path_arcs": []} for c in ks]}


if __name__ == "__main__":
    main([lns(build, decode, parts, greedy, give=routing, take=adopt), walk(1)], "min", reject)
