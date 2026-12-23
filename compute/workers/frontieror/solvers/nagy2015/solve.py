"""Vehicle routing with divisible deliveries and pickups.

Every delivery and every pickup is a client of its own, so splitting a customer is allowed but never forced. PyVRP's
iterated local search runs from two starts, and all routes it accepts feed a set partitioning model.
"""
import time

import numpy as np
import pyvrp
from ortools.sat.python import cp_model
from pyvrp.stop import MaxRuntime

from optkit import main


def model(d, joined):
    """joined: a customer is one client with both loads. Otherwise clients 1..n deliver and n+1..2n pick up."""
    n, D = d["num_customers"], np.array(d["distance_matrix"])
    cs = sorted(d["customers"], key=lambda c: c["id"])
    where = [pyvrp.Location(x=p["x"], y=p["y"]) for p in [d["depot"], *cs]]
    Client = pyvrp.Client
    if joined:
        clients = [Client(i + 1, delivery=[c["delivery_demand"]], pickup=[c["pickup_demand"]]) for i, c in enumerate(cs)]
    else:
        clients = [Client(i + 1, delivery=[c["delivery_demand"]]) for i, c in enumerate(cs)] + \
                  [Client(i + 1, pickup=[c["pickup_demand"]]) for i, c in enumerate(cs)]
    fleet = pyvrp.VehicleType(num_available=len(clients), capacity=[d["vehicle_capacity"]])
    return pyvrp.ProblemData(where, clients, [pyvrp.Depot(0)], [fleet], [D], [np.zeros_like(D)])


class Watch(pyvrp.IteratedLocalSearchCallbacks):
    """Collects the routes of accepted solutions and skips those of poor solutions."""

    def __init__(self, seen):
        self.seen, self.count = seen, 0

    def on_iteration(self, current, candidate, best, cost_evaluator):
        self.count += 1
        if self.count % 5 == 0 and candidate.is_feasible() and cost_evaluator.cost(candidate) < cost_evaluator.cost(best) * 1.02:
            self.seen(candidate)


def visits(route, n, joined):
    """Client numbers of a route, as nodes 1..n (deliver) and n+1..2n (pick up). A customer's delivery goes first."""
    out = []
    for a in route.schedule():
        if a.is_client():
            out += [a.idx + 1, a.idx + 1 + n] if joined else [a.idx + 1]
    for i in range(len(out) - 1):
        if out[i] == out[i + 1] + n:
            out[i], out[i + 1] = out[i + 1], out[i]
    return out


def answer(d, routes):
    n, C, D = d["num_customers"], d["vehicle_capacity"], d["distance_matrix"]
    demand = [0] * (2 * n + 1)
    for c in d["customers"]:
        demand[c["id"]], demand[c["id"] + n] = c["delivery_demand"], c["pickup_demand"]
    place = [0, *range(1, n + 1), *range(1, n + 1)]
    total, detail = 0, []
    assert sorted(u for r in routes for u in r) == list(range(1, 2 * n + 1))
    for r in routes:
        load = sum(demand[u] for u in r if u <= n)
        assert load <= C
        for u in r:
            load += demand[u] if u > n else -demand[u]
            assert load <= C
        way = [0, *r, 0]
        total += sum(D[place[a]][place[b]] for a, b in zip(way, way[1:]))
        stop = {"node": 0, "role": "depot", "customer": 0, "quantity": 0}
        detail.append([stop, *({"node": u, "role": "linehaul" if u <= n else "backhaul", "customer": place[u],
                                "quantity": demand[u]} for u in r), stop])
    return total, {"objective_value": total, "routes": [[0, *r, 0] for r in routes], "routes_detailed": detail}


def partition(n, pool, seconds, hint):
    """The cheapest choice of pooled routes that visits every node once, found with CP-SAT around the best solution."""
    m = cp_model.CpModel()
    keys = list(pool)
    x = [m.new_bool_var("") for _ in keys]
    cover = [[] for _ in range(2 * n + 1)]
    for v, k in zip(x, keys):
        for u in k:
            cover[u].append(v)
        m.add_hint(v, k in hint)
    for c in cover[1:]:
        m.add_exactly_one(c)
    m.minimize(sum(v * pool[k][0] for v, k in zip(x, keys)))
    s = cp_model.CpSolver()
    s.parameters.max_time_in_seconds, s.parameters.num_workers = seconds, 1
    if s.solve(m) in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return [pool[k][1] for v, k in zip(x, keys) if s.value(v)]


def search(seed):
    def work(d, report, deadline):
        n, pool, data = d["num_customers"], {}, model(d, False)
        known = set()

        def seen(solution):
            for r in solution.routes():
                h = r.distance(), r.delivery()[0], r.pickup()[0], r.num_clients()
                if h in known:
                    continue
                known.add(h)
                way, cost = visits(r, n, False), r.distance()
                key = frozenset(way)
                if key not in pool or cost < pool[key][0]:
                    pool[key] = cost, way
        best, start, turn = None, None, 0
        while time.time() < deadline - 1.5:
            left = deadline - time.time()
            params = pyvrp.SolveParams(ils=pyvrp.IteratedLocalSearchParams(callbacks=Watch(seen)))
            r = pyvrp.solve(data, MaxRuntime(min(12, left * 0.7) if left > 6 else left - 1), seed=seed + 10 * turn, collect_stats=False,
                            params=params, initial_solution=start)
            turn += 1
            if r.is_feasible():
                got = answer(d, [visits(q, n, False) for q in r.best.routes()])
                if best is None or got[0] < best[0]:
                    best = got
                    report(*got)
            left = deadline - time.time()
            if best and left > 3:
                hint = {frozenset(q[1:-1]) for q in best[1]["routes"]}
                routes = partition(n, pool, min(8, left - 2), hint)
                got = answer(d, routes) if routes else best
                if got[0] < best[0]:
                    best = got
                    report(*got)
            if best:
                start = pyvrp.Solution(data, [[u - 1 for u in q[1:-1]] for q in best[1]["routes"]])
    work.__name__ = f"ils{seed}"
    return work


def alone(d):
    """Every request by its own vehicle."""
    return answer(d, [[u] for u in range(1, 2 * d["num_customers"] + 1)])[1]


if __name__ == "__main__":
    main([search(1), search(2)], "min", alone)
