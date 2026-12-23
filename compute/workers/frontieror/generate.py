"""Practice instances of our own, in the official formats. generate.py SLUG SIZE SEED > instance.json

They are made only from the published statements, with sizes we guess. They never copy hidden instances.
"""
import json
import sys

import numpy as np


def stocksim2026(size, rng):
    T, N, S = 4 + size, 3 + 2 * size, 1 + size
    r = lambda a, b: int(rng.integers(a, b + 1))
    items, mean = [], []
    for j in range(N):
        H, cost, pack = r(2, 5), r(8, 30), r(2, 8)
        mean.append(r(4, 16))
        items.append({"initial": [r(0, mean[j] // 2) for _ in range(H)], "pack": pack, "volume": r(1, 4), "supplier": r(0, S - 1),
                      "lead": r(1, 3), "minimum": r(1, 4), "regular": cost * pack, "express": int(cost * pack * 1.5), "hold": r(1, 3),
                      "expire": max(1, cost // 3), "lost": cost * 3})
    vol = sum(m * p["volume"] for m, p in zip(mean, items))
    B = 2 ** T - 1
    demand = []
    for b in range(B):
        for f in (0.45, 1.5):
            demand.append([int(rng.poisson(m * f)) for m in mean])
    return {"days": T, "cold_capacity": int(vol * 2.6), "regular_capacity": [int(vol * rng.uniform(0.8, 1.6)) for _ in range(T)],
            "express_capacity": [int(vol * 0.5)] * T, "express_days": max(1, T // 3), "express_fee": 60,
            "suppliers": [{"fee": r(40, 120), "threshold": r(5, 12), "rebate": r(2, 8)} for _ in range(S)], "items": items, "demand": demand}


def wang2019_lmts(size, rng):
    J, last = 4 + 2 * size, 60 * size + 30
    xy = rng.uniform(-10, 10, (J, 2))
    tours = [[j] for j in range(J)]
    while len(tours) < 8 * size + J:
        k = int(rng.integers(2, 5))
        a = int(rng.integers(J))
        near = [int(v) for v in np.argsort(((xy - xy[a]) ** 2).sum(1))[:k + 1]]
        tour = [int(v) for v in rng.permutation(near)[:k]]
        if tour not in tours:
            tours.append(tour)
    routes = []
    for tour in tours:
        t, at, rides = 0, np.zeros(2), []
        for j in tour:
            t += max(1, int(round(np.hypot(*(xy[j] - at)) * 0.9))) + 1
            at = xy[j]
            rides.append(t)
        routes.append({"stops": tour, "ride_times": rides, "duration": t + 1 + int(round(np.hypot(*at) * 0.9))})
    arrivals = [{"time": t, "counts": [int(v) for v in rng.poisson(2.2, J)]} for t in range(0, last - 25, 8)]
    people = sum(sum(a["counts"]) for a in arrivals)
    fleet = int(np.ceil(people / 8 / (last / 19) * 1.15))
    return {"fleet_size": fleet, "capacity": 10, "wait_weight": 2, "ride_weight": 1, "last_departure": last + 40, "arrivals": arrivals,
            "routes": routes}


def barnhart2000(size, rng):
    n, m, c = 10 + 15 * size, 26 + 45 * size, 30 + 150 * size
    arcs = {(i, (i + 1) % n) for i in range(n)}
    while len(arcs) < m:
        a, b = map(int, rng.integers(0, n, 2))
        if a != b:
            arcs.add((a, b))
    return {"network": {"num_nodes": n, "num_arcs": len(arcs), "nodes": list(range(n)),
                        "arcs": [{"arc_id": i, "from_node": a, "to_node": b, "capacity": int(rng.integers(10, 60)), "cost": 0}
                                 for i, (a, b) in enumerate(sorted(arcs))]},
            "commodities": {"num_commodities": c, "commodity_list": [
                (lambda od, q: {"commodity_id": i, "origin": int(od[0]), "destination": int(od[1]), "demand": q, "revenue": q,
                                "artificial_arc_cost": q})(rng.choice(n, 2, replace=False), int(rng.integers(1, 12)))
                for i in range(c)]}, "objective": "minimize"}


def hoffman1993(size, rng):
    rows, cols = 60 * size + 20, 4000 * size ** 2
    order = np.arange(rows)
    out, cost = [], []
    for _ in range(3):  # three hidden covers, so that a partition exists
        p = rng.permutation(order)
        while len(p):
            k = int(rng.integers(3, 8))
            out.append(sorted(map(int, p[:k])))
            cost.append(int(200 + 100 * k + rng.integers(0, 400)))
            p = p[k:]
    while len(out) < cols:
        k = int(rng.integers(2, 9))
        a = int(rng.integers(rows))
        steps = np.cumsum(rng.integers(1, max(2, rows // 12), k)) + a
        out.append(sorted({int(v) % rows for v in steps}))
        cost.append(int(200 + 100 * k + rng.integers(0, 500)))
    base = [int(v) for v in rng.integers(0, 3, len(out))]
    hours = [round(float(v), 2) for v in rng.uniform(5, 40, len(out))]
    D = [[h if b == k else 0.0 for b, h in zip(base, hours)] for k in range(3)]
    total = rows / 4.5 * 22
    return {"dimensions": {"num_rows": rows, "num_cols": len(out)}, "cost_vector": cost, "constraint_matrix_A": {"columns": out},
            "has_base_constraints": True, "base_constraints": {"num_bases": 3, "num_constraints": 3, "D_matrix": {"rows": D},
                                                               "lower_bounds_d1": [total * 0.15] * 3, "upper_bounds_d2": [total * 0.5] * 3}}


if __name__ == "__main__":
    print(json.dumps(globals()[sys.argv[1]](int(sys.argv[2]), np.random.default_rng(int(sys.argv[3])))))
