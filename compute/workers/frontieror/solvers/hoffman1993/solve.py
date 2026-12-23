"""Set partitioning with side limits: HiGHS and CP-SAT race on a cleaned model."""
import numpy as np

from mip import Mip, cpsat, exact
from optkit import main

SCALE = 10000


def rules(d):
    b = d.get("base_constraints")
    if not d.get("has_base_constraints") or not b:
        return []
    n = b["num_constraints"]
    return list(zip(b["D_matrix"]["rows"][:n], b["lower_bounds_d1"][:n], b["upper_bounds_d2"][:n]))


def model(scale):
    def build(d):
        cost, cols, side = d["cost_vector"], d["constraint_matrix_A"]["columns"], rules(d)
        cheapest = {}
        for j, c in enumerate(cols):  # of rotations that are alike in everything but cost, only the cheapest can matter
            key = tuple(sorted(c)), tuple(r[0][j] for r in side)
            if key not in cheapest or cost[j] < cost[cheapest[key]]:
                cheapest[key] = j
        keep = sorted(cheapest.values())
        m, cover = Mip(), [[] for _ in range(d["dimensions"]["num_rows"])]
        for v, j in enumerate(keep):
            m.var(0, 1, cost[j], True)
            for i in cols[j]:
                cover[i].append((v, 1))
        for c in cover:
            m.row(c, 1, 1)
        for w, lo, hi in side:
            slack = len(cover) if scale > 1 else 0  # rounding of the scaled weights; decode() checks the exact limits
            m.row([(v, round(w[j] * scale) if scale > 1 else w[j]) for v, j in enumerate(keep) if w[j]],
                  lo * scale - slack, hi * scale + slack)
        return m, keep
    return build


def decode(d, x, keep):
    chosen = [j for v, j in enumerate(keep) if x[v] > 0.5]
    seen = np.zeros(d["dimensions"]["num_rows"], int)
    for j in chosen:
        seen[d["constraint_matrix_A"]["columns"][j]] += 1
    if np.any(seen != 1):
        return None
    for w, lo, hi in rules(d):
        if not lo - 1e-6 <= sum(w[j] for j in chosen) <= hi + 1e-6:
            return None
    value, on = sum(d["cost_vector"][j] for j in chosen), set(chosen)
    return value, {"objective_value": value, "selected_rotations": chosen,
                   "variable_values": {str(j): float(j in on) for j in range(len(d["cost_vector"]))}}


if __name__ == "__main__":
    main([exact(model(1), decode), cpsat(model(SCALE), decode)], "min")
