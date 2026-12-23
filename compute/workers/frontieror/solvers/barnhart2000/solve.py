"""Unsplittable flow with rejection: column generation on paths, then whole-number search over the generated paths."""
import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from mip import INF, Mip, exact, lns
from optkit import main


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
    for turn in range(12):
        noisy = price * rng.uniform(0.5, 1.5, A) + rng.exponential(0.02 + price.mean() * 0.1, A)
        for k, got in enumerate(shortest(noisy, big)):
            if got:
                add(k, got[1])
    m = Mip()
    use, one = [[] for _ in arcs], [[] for _ in ks]
    for k, way in paths:
        v = m.var(0, 1, -worth[k], True)
        one[k].append((v, 1))
        for e in way:
            use[e].append((v, q[k]))
    for e in range(A):
        if use[e]:
            m.row(use[e], hi=cap[e])
    for r in one:
        if r:
            m.row(r, hi=1)
    return m, paths, bound


def decode(d, x, paths, bound):
    arcs, ks = d["network"]["arcs"], d["commodities"]["commodity_list"]
    way = {}
    for v, (k, p) in enumerate(paths):
        if x[v] > 0.5:
            way[k] = p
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


def reject(d):
    ks = d["commodities"]["commodity_list"]
    return {"objective_value": sum(c["demand"] * c["artificial_arc_cost"] for c in ks),
            "commodities": [{"commodity_id": c["commodity_id"], "rejected": True, "path_arcs": []} for c in ks]}


if __name__ == "__main__":
    main([exact(build, decode, greedy), lns(build, decode, parts, greedy)], "min", reject)
