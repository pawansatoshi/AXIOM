"""Set partitioning with side limits.

Both main workers solve the relaxation over a growing part of the columns. One then solves whole-number models over the
columns with the smallest reduced costs: a column whose reduced cost exceeds the gap can never help, which proves
optimality early. The other dives through the relaxation to a first solution and improves it by re-solving a few flight
legs at a time. CP-SAT joins on small instances.
"""
import time

import numpy as np
from scipy.sparse import csc_matrix, csr_matrix, vstack

from intmodel import INF, Mip, cpsat
from optkit import main, spare

SCALE = 10000


def clean(d):
    """Keep what the checker reads: the first num_cols columns, the first num_rows legs, every leg once per column."""
    n, m = d["dimensions"]["num_cols"], d["dimensions"]["num_rows"]
    cols = d["constraint_matrix_A"]["columns"][:n]
    d["constraint_matrix_A"]["columns"] = [sorted({i for i in c if 0 <= i < m}) for c in cols]
    d["cost_vector"] = d["cost_vector"][:n]
    b = d.get("base_constraints")
    if d.get("has_base_constraints") and b:
        b["D_matrix"]["rows"] = [w[:n] for w in b["D_matrix"]["rows"]]
    return d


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


class Columns:
    """The instance as a sparse matrix, its relaxation and the reduced costs of all columns."""

    def __init__(self, d, seed, deadline):
        self.d, self.seed, self.deadline = d, seed, deadline
        cols, self.side = d["constraint_matrix_A"]["columns"], rules(d)
        self.cost, self.n, self.rows = np.array(d["cost_vector"], float), len(cols), d["dimensions"]["num_rows"]
        self.size = np.fromiter(map(len, cols), np.int64, self.n)
        start = np.r_[0, self.size.cumsum()]
        self.cover = csc_matrix((np.ones(start[-1]), np.concatenate([np.array(c, np.int64) for c in cols if c]), start),
                                shape=(self.rows, self.n))
        self.A = self.cover
        if self.side:
            self.A = vstack([self.cover, csr_matrix(np.array([w for w, _, _ in self.side], float))], format="csc")
        self.lo = np.r_[np.ones(self.rows), [a for _, a, _ in self.side]]
        self.hi = np.r_[np.ones(self.rows), [b for _, _, b in self.side]]
        self.whole = bool(np.all(self.cost == np.round(self.cost)))

    def highs(self, A, cost, up, lo, hi, integer):
        import highspy
        h, lp = highspy.Highs(), highspy.HighsLp()
        h.silent()
        for k, v in {"threads": 1, "random_seed": self.seed, "mip_rel_gap": 0.0, "mip_abs_gap": 0.99 if self.whole else 1e-6}.items():
            h.setOptionValue(k, v)
        lp.num_row_, lp.num_col_ = A.shape
        lp.col_cost_, lp.col_lower_, lp.col_upper_ = cost, np.zeros(len(cost)), up
        lp.row_lower_, lp.row_upper_ = lo, hi
        lp.a_matrix_.format_ = highspy.MatrixFormat.kColwise
        lp.a_matrix_.start_, lp.a_matrix_.index_, lp.a_matrix_.value_ = A.indptr, A.indices, A.data
        if integer:
            lp.integrality_ = [highspy.HighsVarType.kInteger] * len(cost)
        h.passModel(lp)
        return h

    def price(self, allowed=None, rounds=1000):
        """Solve the relaxation, adding columns with negative reduced cost, of those allowed."""
        h = self.h
        for _ in range(rounds):
            h.setOptionValue("time_limit", h.getRunTime() + max(0.1, self.deadline - time.time()))
            h.run()
            self.reduced = self.cost - self.A.T @ np.array(h.getSolution().row_dual)
            new = (self.reduced < -1e-6) & ~self.have
            new = np.flatnonzero(new if allowed is None else new & allowed)
            if not len(new) or time.time() > self.deadline - 0.5:
                break
            most = 3 * self.rows
            if len(new) > most:
                new = new[np.argpartition(self.reduced[new] / np.maximum(self.size[new], 1), most)[:most]]
            self.add(new)
        return np.array(h.getSolution().col_value)

    def add(self, new):
        part = self.A[:, new]
        self.h.addCols(len(new), self.cost[new], np.zeros(len(new)), np.ones(len(new)), part.nnz,
                       part.indptr[:-1].astype(np.int32), part.indices.astype(np.int32), part.data)
        self.have[new] = True
        self.names = np.r_[self.names, new]

    def relax(self):
        """The lower bound. The model starts with costly slack in both directions, so it is never infeasible."""
        k, rng = len(self.lo), np.random.default_rng(self.seed)
        some = 5 * self.rows
        eye = csc_matrix(np.eye(k))
        self.slacks, self.names, self.have = 2 * k, np.full(2 * k, -1), np.zeros(self.n, bool)
        self.h = self.highs(csc_matrix(vstack([eye, -eye]).T), np.full(2 * k, float(self.cost.max()) * 3 + 1),
                            np.full(2 * k, INF), self.lo, self.hi, False)
        pick = np.zeros(self.n, bool)
        if self.n <= some:
            pick[:] = True
        else:
            pick[np.argpartition(self.cost / np.maximum(self.size, 1), some)[:some]] = True
            pick[rng.choice(self.n, some, replace=False)] = True
        self.add(np.flatnonzero(pick))
        self.price()
        bound = self.h.getInfo().objective_function_value
        self.base = np.maximum(self.reduced, 0)
        return np.ceil(bound - 1e-6) if self.whole else bound


def core(d, report, deadline):
    """Whole-number models over more and more of the promising columns."""
    import highspy
    c = Columns(d, 1, deadline)
    bound = c.relax()
    order, want, top, best = np.argsort(c.base, kind="stable"), 10 * c.rows, np.inf, None

    def take(x):
        nonlocal top, best
        got = decode(d, x, range(c.n))
        if got and got[0] < top:
            top, best = got[0], x
            report(*got, state=np.flatnonzero(x > 0.5))
    while time.time() < deadline - 0.5:
        other = report.news()
        if other and other[0] < top:
            x = np.zeros(c.n)
            x[other[1]] = 1
            take(x)
        limit = int(np.sum(c.base < top - bound + 1e-6)) if best is not None else c.n
        use = np.zeros(c.n, bool)
        use[order[:min(limit, want)]] = True
        if best is not None:
            use |= best > 0.5
        which = np.flatnonzero(use)
        h = c.highs(c.A[:, which], c.cost[which], np.ones(len(which)), c.lo, c.hi, True)
        if best is not None:
            s = highspy.HighsSolution()
            s.col_value = list(map(float, best[which]))
            h.setSolution(s)

        def whole(v):
            x = np.zeros(c.n)
            x[which] = np.array(v)[:len(which)]
            return x
        h.cbMipImprovingSolution.subscribe(lambda e: take(whole(e.data_out.mip_solution)))
        h.setOptionValue("time_limit", max(0.2, (deadline - time.time()) * (1.0 if len(which) >= limit else 0.3)))
        h.run()
        if h.getModelStatus() == highspy.HighsModelStatus.kOptimal:
            take(whole(h.getSolution().col_value))
            if best is not None and np.sum(c.base < top - bound + 1e-6) <= len(which):
                report(*decode(d, best, range(c.n)), final=True)
                return
        if len(which) >= c.n:
            return
        want *= 3


def dive(c, rng):
    """Fix the largest fractions of the relaxation, solve it again, and so on. The chosen columns, or None."""
    h, fixed, open_ = c.h, [], np.ones(c.rows, bool)
    try:
        while time.time() < c.deadline - 1:
            allowed = np.asarray(c.cover.T @ (~open_).astype(float)).ravel() == 0
            x = c.price(allowed, 3)
            x[:c.slacks] = 0
            free = np.flatnonzero((x > 1e-6) & (c.names >= 0))
            free = free[[allowed[c.names[j]] for j in free]] if len(free) else free
            if not len(free):
                return None if open_.any() else np.array([c.names[j] for j in fixed])
            order = free[np.argsort(-(x[free] + rng.random(len(free)) * 0.15))]
            took = 0
            for j in order:
                legs = c.d["constraint_matrix_A"]["columns"][c.names[j]]
                if open_[legs].all() and (x[j] > 0.98 or took < 1 + c.rows // 200):
                    took += x[j] <= 0.98
                    open_[legs] = False
                    fixed.append(j)
                    h.changeColBounds(int(j), 1.0, 1.0)
            if not open_.any():
                return np.array([c.names[j] for j in fixed])
        return None
    finally:
        for j in fixed:
            h.changeColBounds(int(j), 0.0, 1.0)


def rows_at_a_time(d, report, deadline):
    """Dive to a solution, then solve small parts of it again as whole-number models."""
    import highspy
    c, rng = Columns(d, 2, deadline), np.random.default_rng(2)
    c.relax()
    top, best, legs = np.inf, None, 60.0

    def take(chosen):
        nonlocal top, best
        x = np.zeros(c.n)
        x[chosen] = 1
        got = decode(d, x, range(c.n))
        if got and got[0] < top - 1e-9:
            top, best = got[0], np.array(chosen)
            report(*got, state=best)
    dives, by_row = 0, c.cover.tocsr()
    while time.time() < deadline - 0.5:
        other = report.news()
        if other and other[0] < top:
            top, best = other
        if best is None or dives < 3:
            dives += 1
            got = dive(c, rng)
            if got is not None:
                take(got)
            continue
        # Free the legs of some rotations that compete for good columns.
        owner = np.full(c.rows, -1)
        for i, j in enumerate(best):
            owner[d["constraint_matrix_A"]["columns"][j]] = i
        picked, free = {int(rng.integers(len(best)))}, np.zeros(c.rows, bool)
        while free.sum() < min(legs, c.rows):
            i = list(picked)[int(rng.integers(len(picked)))]
            mine = d["constraint_matrix_A"]["columns"][best[i]]
            row = by_row[int(mine[int(rng.integers(len(mine)))])].indices if len(mine) else []
            if len(row):
                some = row[rng.integers(len(row), size=8)]
                j = some[np.argmin(c.base[some])]
                picked |= {int(owner[k]) for k in d["constraint_matrix_A"]["columns"][j]}
            if rng.random() < 0.1:
                picked.add(int(rng.integers(len(best))))
            for i in picked:
                free[d["constraint_matrix_A"]["columns"][best[i]]] = True
        inside = np.flatnonzero(np.asarray(c.cover.T @ free.astype(float)).ravel() == c.size)
        if len(inside) > 6000:
            inside = inside[np.argpartition(c.base[inside], 6000)[:6000]]
        keep = np.array([j for i, j in enumerate(best) if i not in picked], int)
        inside = np.union1d(inside, best[list(picked)])
        inside = np.setdiff1d(inside, keep)
        used = np.asarray(c.A[:, keep].sum(axis=1)).ravel()
        rows = np.r_[np.flatnonzero(free), np.arange(c.rows, len(c.lo))]
        h = c.highs(csc_matrix(c.A[:, inside][rows]), c.cost[inside], np.ones(len(inside)), (c.lo - used)[rows], (c.hi - used)[rows], True)
        s = highspy.HighsSolution()
        s.col_value = np.isin(inside, best).astype(float).tolist()
        h.setSolution(s)
        limit = min(2.0, max(0.1, deadline - time.time() - 0.3))
        h.setOptionValue("time_limit", limit)
        t = time.time()
        h.run()
        took = time.time() - t
        legs = max(15.0, legs * 0.9) if took > 0.9 * limit else min(c.rows, legs * 1.08) if took < 0.4 else legs
        if h.getInfo().primal_solution_status == 2:
            take(np.r_[keep, inside[np.array(h.getSolution().col_value) > 0.5]])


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


def small_only(d, report, deadline):
    if len(d["cost_vector"]) <= 40000:
        cpsat(model(SCALE), decode)(d, report, deadline)


if __name__ == "__main__":
    main([core, rows_at_a_time, spare(small_only)], "min", margin=4.0, prepare=clean)
