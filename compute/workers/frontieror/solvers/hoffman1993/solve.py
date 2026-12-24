"""Set partitioning with side limits.

Both main workers solve the relaxation over a growing part of the columns. One then solves whole-number models over the
columns with the smallest reduced costs: a column whose reduced cost exceeds the gap can never help, which proves
optimality early. The other dives through the relaxation to a first solution and improves it by re-solving a few flight
legs at a time. Where the relaxation is weak, a tree search and a local search in compiled code find far better plans, and pass
them on.
"""
import heapq
import time
from types import SimpleNamespace

import numpy as np
from numba import njit
from scipy.sparse import csc_matrix, csr_matrix, vstack

from intmodel import INF
from optkit import main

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
        self.limits = (np.array([w for w, _, _ in self.side], float).reshape(len(self.side), self.n),  # weights, least, most
                       *(np.array([x[k] for x in self.side], float) for k in (1, 2)))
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
    begun = time.time()
    while time.time() < deadline - 0.5:
        if weak(c, top, bound, begun):
            return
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
        h.setOptionValue("time_limit", max(0.2, (deadline - time.time()) * (1.0 if best is not None and len(which) >= limit else 0.3 if best is not None else 0.15)))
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
    bound, begun = c.relax(), time.time()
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
        if weak(c, top, bound, begun):
            return branch(3, (10.0, 5.0), 50, 500000, 0)(d, report, deadline)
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


@njit(cache=False)
def swap(seed, steps, cp, ci, rp, ri, side, lo, hi, red, cost, weight, own, inside, best, chosen, heat, grow, decay):
    """Local search over plans in which some legs are open: put in a column for an open leg, take out what it hits.

    A plan costs its reduced costs plus a weight for every open leg. Weights grow while a leg stays open and shrink
    with every full plan, so the search swings between full plans and cheap ones. Returns the best cost.
    """
    np.random.seed(seed)
    m, n = len(own), len(red)
    todo, where, k = np.zeros(m, np.int64), np.full(m, -1), 0  # the open legs, and the place of each in that list
    for i in range(m):
        if own[i] < 0:
            todo[k], where[i] = i, k
            k += 1
    tabu, seen, sides = np.zeros(n, np.int64), np.full(n, -1), len(lo)
    total_side, change = np.zeros(sides), np.zeros(sides)
    for j in range(n):
        if inside[j]:
            total_side += side[:, j]
    unit = heat * 1000 / np.maximum(1e-9, np.abs(hi))  # what breaking a side limit costs
    for it in range(steps):
        if k == 0:
            break
        i = todo[np.random.randint(k)]
        many, pick, low = rp[i + 1] - rp[i], -1, np.inf
        if many == 0:
            break
        first = np.random.randint(many)
        for q in range(min(many, 300)):
            j = ri[rp[i] + (first + q) % many]
            v = red[j] - heat * np.log(1.0 - np.random.random())
            for z in range(sides):
                change[z] = side[z, j]
            for a in range(cp[j], cp[j + 1]):
                o = own[ci[a]]
                v -= weight[ci[a]]
                if o >= 0 and seen[o] != j:
                    seen[o] = j
                    v -= red[o]
                    for z in range(cp[o], cp[o + 1]):
                        v += weight[ci[z]]
                    for z in range(sides):
                        change[z] -= side[z, o]
            for a in range(cp[j], cp[j + 1]):
                if own[ci[a]] >= 0:
                    seen[own[ci[a]]] = -1
            for z in range(sides):
                x = total_side[z] + change[z]
                v += unit[z] * (max(0.0, x - hi[z]) + max(0.0, lo[z] - x))
            if tabu[j] > it:
                v += 1e9
            if v < low:
                low, pick = v, j
        for a in range(cp[pick], cp[pick + 1]):
            o = own[ci[a]]
            if o >= 0:
                inside[o], tabu[o] = 0, it + 10 + np.random.randint(10)
                for z in range(sides):
                    total_side[z] -= side[z, o]
                for z in range(cp[o], cp[o + 1]):
                    r = ci[z]
                    own[r], todo[k], where[r] = -1, r, k
                    k += 1
        for a in range(cp[pick], cp[pick + 1]):
            r = ci[a]
            own[r] = pick
            k -= 1
            last = todo[k]
            todo[where[r]], where[last] = last, where[r]
            where[r] = -1
        inside[pick] = 1
        for z in range(sides):
            total_side[z] += side[z, pick]
        for q in range(k):
            weight[todo[q]] += grow
        if k == 0:
            total = 0.0
            for j in range(n):
                if inside[j]:
                    total += cost[j]
            if total < best and np.all(total_side >= lo - 1e-7) and np.all(total_side <= hi + 1e-7):
                best = total
                chosen[:] = inside
            weight *= decay
            for _ in range(3):
                o = own[np.random.randint(m)]
                if o >= 0:
                    inside[o], tabu[o] = 0, it + 20
                    for z in range(sides):
                        total_side[z] -= side[z, o]
                    for z in range(cp[o], cp[o + 1]):
                        r = ci[z]
                        own[r], todo[k], where[r] = -1, r, k
                        k += 1
    return best


@njit(cache=False)
def tree(bits, side, lo, hi, load, red, cp, ci, m, best, cand, many, branch, wide, at, cover, used, size, path, out, level, nodes):
    """Depth first search for exact covers: take the open leg with the fewest columns left and try each of them.

    All arrays with a row per level keep the state, so a search can be continued. A plan costs its reduced costs, which
    differ from the true cost by the lower bound. Returns the best, the length of a new plan in out, and the state.
    """
    count, found, words = np.zeros(m, np.int64), 0, bits.shape[1]
    while level >= 0 and nodes > 0:
        if at[level] >= wide[level]:
            level -= 1
            continue
        j = branch[level, at[level]]
        at[level] += 1
        value, new = used[level] + red[j], level + 1
        if value >= best - 1e-9:
            continue
        nodes -= 1
        path[level] = j
        full, good = size[level] + cp[j + 1] - cp[j], True
        for z in range(len(lo)):  # weights are never negative, so a plan that has too much stays that way
            load[new, z] = load[level, z] + side[z, j]
            good &= load[new, z] <= hi[z] + 1e-7 and (full < m or load[new, z] >= lo[z] - 1e-7)
        if not good:
            continue
        if full == m:
            best, found = value, new
            out[:new] = path[:new]
            continue
        if new >= len(cand):
            continue
        count[:] = 0
        k = 0
        for q in range(many[level]):
            i = cand[level, q]
            if value + red[i] >= best:
                continue
            hit = False
            for w in range(words):
                if bits[i, w] & bits[j, w]:
                    hit = True
                    break
            if hit:
                continue
            cand[new, k] = i
            k += 1
            for a in range(cp[i], cp[i + 1]):
                count[ci[a]] += 1
        for w in range(words):
            cover[new, w] = cover[level, w] | bits[j, w]
        leg, few = -1, 1 << 60
        for i in range(m):
            if count[i] < few and not (cover[new, i // 64] >> np.uint64(i % 64)) & np.uint64(1):
                leg, few = i, count[i]
        if few == 0:
            continue
        t = 0
        for q in range(k):
            i = cand[new, q]
            if (bits[i, leg // 64] >> np.uint64(leg % 64)) & np.uint64(1):
                branch[new, t] = i
                t += 1
        many[new], wide[new], at[new], used[new], size[new] = k, t, 0, value, full
        level = new
    return best, found, level, nodes


def masks(cover):
    """The legs of every column as bits."""
    rows, n = cover.shape
    bits = np.zeros((n, (rows + 63) // 64), np.uint64)
    np.bitwise_or.at(bits, (np.repeat(np.arange(n), np.diff(cover.indptr)), cover.indices // 64),
                     np.uint64(1) << (cover.indices % 64).astype(np.uint64))
    return bits


class Tree:
    """State of one tree search over the columns in a given order."""

    def __init__(self, c, bits, order):
        deep, words = min(c.rows, 80) + 1, bits.shape[1]
        self.cand, self.branch = (np.zeros((deep, len(order)), np.int32) for _ in range(2))
        self.many, self.wide, self.at, self.size = (np.zeros(deep, np.int64) for _ in range(4))
        self.used, self.cover, self.path = np.zeros(deep), np.zeros((deep, words), np.uint64), np.zeros(deep + 1, np.int64)
        self.load = np.zeros((deep + 1, len(c.limits[1])))
        legs = np.bincount(np.concatenate([c.cover.indices[c.cover.indptr[j]:c.cover.indptr[j + 1]] for j in order]), minlength=c.rows)
        leg = int(np.argmin(legs))
        self.has = (bits[:, leg // 64] >> np.uint64(leg % 64)) & np.uint64(1)
        self.start(order)

    def start(self, order):
        first = order[self.has[order] > 0]
        self.cand[0], self.many[0], self.branch[0, :len(first)], self.wide[0], self.at[0], self.level = order, len(order), first, len(first), 0, 0

    def go(self, c, bits, columns, best, nodes):
        out = np.zeros(len(self.path), np.int64)
        got, found, self.level, _ = tree(bits, *c.limits, self.load, c.base, *columns, c.rows, best, self.cand, self.many, self.branch, self.wide, self.at,
                                         self.cover, self.used, self.size, self.path, out, self.level, nodes)
        return got, out[:found]


def guess(d, report, deadline):
    """Tree search and local search in turn. Leaves the processor to the others once they are close to the bound."""
    c, rng = Columns(d, 3, deadline), np.random.default_rng(3)
    bound = c.relax()
    parts = [x.astype(np.int64) for a in (c.cover, c.cover.tocsr()) for x in (a.indptr, a.indices)]
    mean, best, chosen = float(np.mean(np.abs(c.cost))), np.inf, np.zeros(c.n, np.int64)
    own, inside, weight = np.full(c.rows, -1), np.zeros(c.n, np.int64), np.full(c.rows, mean * 0.2)

    def take(columns):
        nonlocal best
        x = np.zeros(c.n)
        x[columns] = 1
        got = decode(d, x, range(c.n))
        if got and got[0] < best:
            best = got[0]
            report(*got, state=np.array(columns))
    bits = masks(c.cover)
    order = np.argsort(c.base, kind="stable")
    order = order[c.size[order] > 0]
    every, order = len(order) <= 50000 and np.all(c.limits[0] >= 0), order[:50000]
    whole, short = Tree(c, bits, order), Tree(c, bits, order)
    turn, steps, nodes, per = 0, 1000, 1000, np.maximum(c.size, 1)
    while time.time() < deadline - 0.5:
        other = report.news()
        if other and other[0] < best:
            best = other[0]
            if best < bound + 0.05 * abs(bound):
                return
        t, kind = time.time(), turn % 4
        gap = best - bound + 1e-6 if best < np.inf else np.inf  # what a plan's reduced costs must stay below
        if whole.level < 0 and every:
            return  # every plan was tried
        if kind < 2 and whole.level >= 0:
            new = whole.go(c, bits, parts[:2], gap, nodes)[1]
        elif kind < 3:
            key = c.base / per ** rng.choice([0.0, 0.5, 1.0]) * np.exp(rng.choice([0.3, 1.0]) * rng.standard_normal(c.n))
            short.start(order[np.argsort(key[order], kind="stable")])
            new = short.go(c, bits, parts[:2], gap, nodes)[1]
        else:
            if turn % 8 == 3:
                heat, grow, decay = mean * rng.choice([0.01, 0.02, 0.05]), mean * rng.choice([0.0002, 0.0005, 0.002]), rng.choice([0.5, 0.7, 0.9])
                weight *= decay
            swap(int(rng.integers(1 << 30)), steps, *parts, *c.limits, c.base, c.cost, weight, own, inside, best, chosen, heat, grow, decay)
            new = np.flatnonzero(chosen)
        if len(new):
            take(new)
        spent = max(time.time() - t, 0.01)
        if turn > 3 and kind == 3:
            steps = int(np.clip(steps * 0.7 / spent, 1000, 1000000))
        elif turn > 3:
            nodes = int(np.clip(nodes * 0.7 / spent, 1000, 5000000))
        turn += 1


def branch(seed, greed, small, nodes, wait):
    """Branch and bound that solves the relaxation again at every node, for instances where one relaxation says little.

    Every open node sits in one queue per value of greed: the reward, in average leg prices, for a leg that is covered.
    Large values dive to full plans, small ones improve the bound. Once few legs are open, the tree search ends the part.
    """
    def work(d, report, deadline):
        import highspy
        if wait and len(d["cost_vector"]) > 50000:
            return  # there the other workers need the processor and the memory
        c = Columns(d, seed, deadline)
        lower = c.relax()
        time.sleep(max(0, min(wait, deadline - time.time() - 1)))
        best, queues, done, count = np.inf, [[] for _ in greed], set(), 0
        A, cover, price, m = c.A, c.cover, max(abs(lower), 1.0) / c.rows, c.rows
        step = 0.99 if c.whole else 1e-6

        def take(chosen):
            nonlocal best
            x = np.zeros(c.n)
            x[chosen] = 1
            got = decode(d, x, range(c.n))
            if got and got[0] < best:
                best = got[0]
                report(*got, state=np.array(chosen))

        def add(bound, open_, rank, node):
            nonlocal count
            count += 1
            for g, q in zip(greed, queues):
                heapq.heappush(q, (bound + price * (rank + g * open_.sum()), count, bound, node))

        def solve(cols, open_, fixed, cost, used):
            """Relax what is left after fixing columns, and keep it as a node."""
            rows = np.r_[np.flatnonzero(open_), np.arange(m, len(c.lo))]
            if not open_.any():
                return take(fixed)
            if not len(cols):
                return
            part = csc_matrix(A[:, cols][rows])
            h = c.highs(part, c.cost[cols], np.full(len(cols), INF), (c.lo - used)[rows], (c.hi - used)[rows], False)
            h.setOptionValue("time_limit", max(0.1, deadline - 0.5 - time.time()))
            h.run()
            bound = cost + h.getInfo().objective_function_value
            if h.getModelStatus() != highspy.HighsModelStatus.kOptimal or bound > best - step:
                return
            s = h.getSolution()
            x = np.array(s.col_value)
            if np.all((x < 1e-6) | (np.abs(x - 1) < 1e-6)):
                return take(fixed + list(cols[x > 0.5]))
            reduced = np.maximum(c.cost[cols] - part.T @ np.array(s.row_dual), 0)
            add(bound, open_, 0, (cols, open_, fixed, cost, used, reduced, x))

        def finish(cols, open_, fixed, bound, used, reduced):
            legs = np.flatnonzero(open_)
            q = SimpleNamespace(rows=len(legs), cover=csc_matrix(cover[:, cols][legs]), base=reduced)
            q.limits = c.limits[0][:, cols], c.limits[1] - used[m:], c.limits[2] - used[m:]
            q.cover.sort_indices()
            bits = masks(q.cover)
            t = Tree(q, bits, np.argsort(reduced, kind="stable"))
            new = t.go(q, bits, (q.cover.indptr.astype(np.int64), q.cover.indices.astype(np.int64)), best - bound - step, nodes)[1]
            if len(new):
                take(fixed + list(cols[new]))
        start = np.flatnonzero(c.size > 0)
        if len(start) > 20000:
            start = start[np.argpartition(c.base[start], 20000)[:20000]]
        solve(start, np.ones(m, bool), [], 0.0, np.zeros(len(c.lo)))
        turn = 0
        while any(queues) and time.time() < deadline - 0.5:
            turn += 1
            q = queues[turn % len(queues)]
            if turn % 20 == 0:
                other = report.news()
                if other and other[0] < best:
                    best = other[0]
                if best < lower + 0.05 * abs(lower):
                    return
            if not q:
                continue
            _, name, bound, node = heapq.heappop(q)
            if name in done or bound > best - step:
                continue
            done.add(name)
            if len(node) == 6:  # a column to fix, not yet looked at
                cols, open_, fixed, cost, used, j = node
                left = np.asarray(cover[:, cols][cover.indices[cover.indptr[j]:cover.indptr[j + 1]]].sum(0)).ravel() == 0
                solve(cols[left], open_, fixed, cost, used)
                continue
            cols, open_, fixed, cost, used, reduced, x = node
            keep = reduced < best - bound
            cols, reduced, x = cols[keep], reduced[keep], x[keep]
            if open_.sum() <= small:
                finish(cols, open_, fixed, bound, used, reduced)
                continue
            legs = np.flatnonzero(open_)
            byrow = cover[:, cols][legs].tocsr()
            i = np.argmin(np.diff(byrow.indptr))
            kids = byrow.indices[byrow.indptr[i]:byrow.indptr[i + 1]]
            for rank, k in enumerate(kids[np.lexsort((reduced[kids], -x[kids]))]):
                j = int(cols[k])
                if bound + reduced[k] > best - step:
                    continue
                rest = open_.copy()
                rest[cover.indices[cover.indptr[j]:cover.indptr[j + 1]]] = False
                add(bound + reduced[k], rest, rank, (cols, rest, fixed + [j], cost + c.cost[j], used + A[:, [j]].toarray().ravel(), j))
    work.__name__ = f"branch{seed}"
    return work


def weak(c, top, bound, begun):
    """Whether whole-number models get nowhere: some time is gone and the best plan is far from the bound."""
    return time.time() - begun > (0.12 if c.n <= 50000 else 0.4) * (c.deadline - begun) and top > bound + 0.2 * abs(bound)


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
    main([core, rows_at_a_time, guess, branch(4, (6.0,), 40, 500000, 2)], "min", margin=4.0, prepare=clean)
