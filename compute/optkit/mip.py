"""A small mixed-integer model that several free solvers and a neighbourhood search can share.

m = Mip(); x = m.var(0, 5, cost, True); m.row({x: 2, y: -1}, lo, hi)
exact(m, decode) and lns(m, decode, neighbourhoods, start) are workers for optkit.main.
decode(values) returns (objective, solution) or None, so what is reported is always recomputed from the decisions.

highspy and ortools each carry their own HiGHS and cannot both be loaded in one process. So a worker imports the one it
needs itself, and nothing at the top of a solver file may import either.
"""
import os
import sys
import time
from collections import defaultdict

import numpy as np

INF = float("inf")
TRACE = os.environ.get("TRACE")


class Mip:
    def __init__(self):
        self.lo, self.hi, self.cost, self.integer = [], [], [], []
        self.rlo, self.rhi, self.start, self.index, self.value = [], [], [0], [], []

    def var(self, lo=0.0, hi=INF, cost=0.0, integer=False):
        self.lo.append(lo)
        self.hi.append(hi)
        self.cost.append(cost)
        self.integer.append(integer)
        return len(self.lo) - 1

    def row(self, terms, lo=-INF, hi=INF):
        terms = terms.items() if isinstance(terms, dict) else terms
        for j, a in terms:
            self.index.append(j)
            self.value.append(a)
        self.start.append(len(self.index))
        self.rlo.append(lo)
        self.rhi.append(hi)

    def highs(self, relaxed=False, **options):
        import highspy
        h, lp = highspy.Highs(), highspy.HighsLp()
        h.silent()
        for k, v in {"threads": 1, "mip_rel_gap": 0.0, "mip_abs_gap": 1e-6, **options}.items():
            h.setOptionValue(k, v)
        lp.num_col_, lp.num_row_ = len(self.lo), len(self.rlo)
        lp.col_cost_, lp.col_lower_, lp.col_upper_ = map(np.array, (self.cost, self.lo, self.hi))
        lp.row_lower_, lp.row_upper_ = np.array(self.rlo, float), np.array(self.rhi, float)
        lp.a_matrix_.format_ = highspy.MatrixFormat.kRowwise
        lp.a_matrix_.start_, lp.a_matrix_.index_ = np.array(self.start), np.array(self.index)
        lp.a_matrix_.value_ = np.array(self.value, float)
        if not relaxed:
            lp.integrality_ = [highspy.HighsVarType.kInteger if i else highspy.HighsVarType.kContinuous for i in self.integer]
        h.passModel(lp)
        return h


def _start(h, x):
    import highspy
    s = highspy.HighsSolution()
    s.col_value = list(map(float, x))
    h.setSolution(s)


def cpsat(build, decode, threads=1, **options):
    """CP-SAT on the whole model. Every variable must be able to take whole values, and all data must be whole."""
    def sat(instance, report, deadline):
        from ortools.sat.python import cp_model
        m, *extra = build(instance)
        c = cp_model.CpModel()
        big = max(1, round(max((h for h in m.hi if h < INF), default=1))) * 100
        v = [c.new_int_var(int(np.ceil(a - 1e-9)), int(b + 1e-9) if b < INF else big, "") for a, b in zip(m.lo, m.hi)]
        for i in range(len(m.rlo)):
            a, b = m.start[i], m.start[i + 1]
            total = cp_model.LinearExpr.weighted_sum([v[j] for j in m.index[a:b]], [round(w) for w in m.value[a:b]])
            lo, hi = (int(np.clip(w, -2 ** 60, 2 ** 60)) for w in (m.rlo[i], m.rhi[i]))
            c.add_linear_constraint(total, lo, hi)
        c.minimize(cp_model.LinearExpr.weighted_sum(v, [round(w) for w in m.cost]))

        class Tell(cp_model.CpSolverSolutionCallback):
            def on_solution_callback(self):
                x = np.array([self.value(a) for a in v], float)
                got = decode(instance, x, *extra)
                if got:
                    report(*got, state=x)
        s = cp_model.CpSolver()
        s.parameters.max_time_in_seconds = max(1.0, deadline - time.time())
        s.parameters.num_workers = threads
        for k, w in options.items():
            setattr(s.parameters, k, w)
        if s.solve(c, Tell()) == cp_model.OPTIMAL:
            got = decode(instance, np.array([s.value(a) for a in v], float), *extra)
            if got:
                report(*got, final=True)
    return sat


def exact(build, decode, start=None, **options):
    """Branch and bound on the whole model. build(instance) returns the model or (model, extra)."""
    def bnb(instance, report, deadline):
        import highspy
        m, *extra = build(instance)
        h = m.highs(**options)
        if start:
            x = start(instance, m, *extra)
            if x is not None:
                got = decode(instance, x, *extra)
                if got:
                    report(*got)
                _start(h, x)

        def improved(e):
            y = np.array(e.data_out.mip_solution)
            got = decode(instance, y, *extra)
            if got:
                report(*got, state=y)
        h.cbMipImprovingSolution.subscribe(improved)
        h.setOptionValue("time_limit", max(1.0, deadline - time.time()))
        h.run()
        if h.getModelStatus() == highspy.HighsModelStatus.kOptimal:
            got = decode(instance, np.array(h.getSolution().col_value), *extra)
            if got:
                report(*got, final=True)
    return bnb


def lns(build, decode, neighbourhoods, start, sub=1.5, seed=1, give=None, take=None):
    """Free a part of the integer variables, keep the others, solve, repeat.

    neighbourhoods(instance, model, extra, rng, size, x) returns (kind, variables to free). size[kind] is a share of the
    problem. It grows while parts of that kind are easy to solve and shrinks when they are not.

    Without give and take, workers exchange the variables themselves. give(x, *extra) turns them into a state that other
    kinds of worker understand; take(instance, extra, state) returns (x, model, *extra) for one, with new columns if needed.
    Such a model is only part of the problem, so solving all of it proves nothing.
    """
    def fix_and_solve(instance, report, deadline):
        import highspy
        rng = np.random.default_rng(seed)
        m, *extra = build(instance)
        x = start(instance, m, *extra)
        if x is None:
            return
        got = decode(instance, x, *extra)
        if got:
            report(*got)

        def load():
            cost, lo, hi = np.array(m.cost), np.array(m.lo, float), np.array(m.hi, float)
            return (cost, lo, hi, np.array(m.integer), np.arange(len(lo), dtype=np.int32),
                    m.highs(mip_rel_gap=1e-5, mip_heuristic_effort=0.2))
        x = np.array(x, float)
        cost, lo, hi, ints, every, h = load()
        value, sizes = float(cost @ x), defaultdict(lambda: 0.1)
        while time.time() < deadline - 0.5:
            other = report.news()
            if other and take:
                x2, m2, *extra2 = take(instance, extra, other[1])
                if float(np.array(m2.cost) @ x2) < value - 1e-6:
                    x, m, extra = np.array(x2, float), m2, extra2
                    cost, lo, hi, ints, every, h = load()
                    value = float(cost @ x)
            elif other and cost @ other[1] < value - 1e-6:
                x, value = other[1], float(cost @ other[1])
            kind, free = neighbourhoods(instance, m, extra, rng, sizes, x)
            held = ints.copy()
            held[free] = False
            l2, h2 = np.where(held, np.round(x), lo), np.where(held, np.round(x), hi)
            h.clearSolver()
            h.changeColsBounds(len(every), every, l2, h2)
            _start(h, x)
            limit = min(sub, deadline - time.time() - 0.2)
            h.setOptionValue("time_limit", max(0.2, limit))
            t0 = time.time()
            h.run()
            took = time.time() - t0
            size = sizes[kind]
            if TRACE:
                print(f"  {time.time() - deadline:6.1f} kind {kind} size {size:.2f} free {len(free)} took {took:.2f}", file=sys.stderr)
            done = h.getModelStatus() == highspy.HighsModelStatus.kOptimal
            sizes[kind] = min(1.0, size * 1.15) if done and took < sub / 3 else max(0.01, size * 0.85) if not done else size
            if h.getInfo().primal_solution_status != 2:
                continue
            y = np.array(h.getSolution().col_value)
            if cost @ y < value - 1e-6:
                x, value = y, float(cost @ y)
                got = decode(instance, x, *extra)
                if got:
                    report(*got, state=give(x, *extra) if give else x)
            if done and take is None and size >= 1.0 and len(free) >= ints.sum():
                got = decode(instance, x, *extra)
                if got:
                    report(*got, final=True)
                return
    return fix_and_solve
