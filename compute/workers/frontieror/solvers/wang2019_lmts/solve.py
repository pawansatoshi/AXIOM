"""Last-mile shuttles: a minute-by-minute model of departures, boardings, queues and idle vehicles.

Vehicles are identical, so the model only counts them and the timetable is handed out first come, first served.
"""
import numpy as np

from mip import Mip, lns
from optkit import main

UNSERVED = 10000


def setup(d):
    J, last = len(d["arrivals"][0]["counts"]), d["last_departure"]
    come = np.zeros((last + 1, J), int)
    for a in d["arrivals"]:
        come[a["time"]] += a["counts"]
    return J, last, come


def build(d):
    J, last, come = setup(d)
    m, cap, M = Mip(), d["capacity"], d["fleet_size"]
    total = come.cumsum(0)
    x, load = {}, {}
    flow = [[{} for _ in range(last + 1)] for _ in range(J)]
    out = [{} for _ in range(last + 1)]
    for k, r in enumerate(d["routes"]):
        for t in range(last + 1):
            ready = int(sum(total[t, j] for j in r["stops"]))
            if not ready:
                continue
            v = x[k, t] = m.var(0, min(M, -(-ready // cap) if ready < cap * M else M), 0, True)
            row = {v: -cap}
            for p, (j, w) in enumerate(zip(r["stops"], r["ride_times"])):
                if total[t, j]:
                    b = load[k, t, p] = m.var(0, int(min(total[t, j], cap * M)), d["ride_weight"] * w)
                    row[b] = 1
                    flow[j][t][b] = 1
            m.row(row, hi=0)
            m.row({**{b: 1 for b in row if b != v}, v: -1}, 0)
            out[t][v] = 1
    for j in range(J):
        before = None
        for t in range(last + 1):
            q = m.var(0, int(total[t, j]), d["wait_weight"] if t < last else UNSERVED)
            m.row({**flow[j][t], q: 1, **({before: -1} if before is not None else {})}, int(come[t, j]), int(come[t, j]))
            before = q
    before = None
    back = [{} for _ in range(last + 1)]
    for (k, t), v in x.items():
        if t + d["routes"][k]["duration"] <= last:
            back[t + d["routes"][k]["duration"]][v] = -1
    for t in range(last + 1):
        idle = m.var(0, M)
        start = M if before is None else 0
        m.row({**out[t], **back[t], idle: 1, **({before: -1} if before is not None else {})}, start, start)
        before = idle
    return m, x, load


def decode(d, values, x, load):
    cap, trips, free, cost = d["capacity"], [], [0] * d["fleet_size"], 0
    J, last, come = setup(d)
    left = come.cumsum(0)
    for (k, t), v in sorted(x.items(), key=lambda kv: kv[0][1]):
        n = int(round(values[v]))
        if not n:
            continue
        r = d["routes"][k]
        board = [int(round(values[load[k, t, p]])) if (k, t, p) in load else 0 for p in range(len(r["stops"]))]
        for _ in range(n):  # split the passengers over equal departures
            room, mine = cap, [0] * len(board)
            for p in range(len(board)):
                mine[p] = min(room, board[p])
                board[p] -= mine[p]
                room -= mine[p]
            if room == cap:
                continue
            who = min(range(len(free)), key=free.__getitem__)
            if free[who] > t:
                return None
            free[who] = t + r["duration"]
            trips.append({"vehicle": who, "departure": t, "route": k, "board": mine})
            for j, w, q in zip(r["stops"], r["ride_times"], mine):
                left[t:, j] -= q
                cost += d["ride_weight"] * w * q
        if any(board):
            return None
    if left.min() < 0 or left[last].any():
        return None
    cost += int(left[:last].sum()) * d["wait_weight"]
    return cost, {"objective_value": cost, "trips": trips}


def rule(d, fill, slack):
    """Send a vehicle as soon as a route is well filled: departures {(route, minute): count}, or None if people stay."""
    J, last, come = setup(d)
    queue, free, trips, cost = np.zeros(J, int), [0] * d["fleet_size"], {}, 0
    for t in range(last + 1):
        queue += come[t]
        for who in range(len(free)):
            if free[who] > t or not queue.any():
                continue
            best, pick = 0, None
            for k, r in enumerate(d["routes"]):
                room, value = d["capacity"], 0.0
                for j, w in zip(r["stops"], r["ride_times"]):
                    q = min(room, queue[j])
                    room -= q
                    value += q
                full = d["capacity"] - room
                urgent = t >= last - slack or not come[t:].any()
                if full and (full >= fill * d["capacity"] or urgent) and value / r["duration"] > best:
                    best, pick = value / r["duration"], k
            if pick is None:
                continue
            r, room = d["routes"][pick], d["capacity"]
            for j, w in zip(r["stops"], r["ride_times"]):
                q = min(room, queue[j])
                queue[j] -= q
                room -= q
                cost += q * w * d["ride_weight"]
            free[who] = t + r["duration"]
            trips[pick, t] = trips.get((pick, t), 0) + 1
        cost += int(queue.sum()) * (d["wait_weight"] if t < last else UNSERVED)
    return cost, trips


def begin(d, m, x, load):
    _, trips = min((rule(d, f, s) for f in (0.3, 0.5, 0.7, 0.85, 1.0) for s in (10, 30, 60)), key=lambda c: c[0])
    h = m.highs(relaxed=True)
    ids = np.array(list(x.values()), np.int32)
    n = np.array([float(trips.get(k, 0)) for k in x])
    h.changeColsBounds(len(ids), ids, n, n)
    h.run()
    return np.array(h.getSolution().col_value)


def parts(d, m, extra, rng, sizes, values):
    """Free the departures of one stretch of time, on all routes or on the routes near some stops."""
    x, _ = extra
    last, kind = d["last_departure"], int(rng.integers(2))
    size = sizes[kind]
    long = max(3, size * (last + 1) * (1 if kind == 0 else 2.5))
    first = rng.uniform(-long / 2, last + 1 - long / 2)
    some = None
    if kind:
        J = len(d["arrivals"][0]["counts"])
        some = set(rng.choice(J, max(1, J // 2), replace=False))
    return kind, [v for (k, t), v in x.items() if first <= t < first + long and
                  (some is None or values[v] > 0.5 or some.issuperset(d["routes"][k]["stops"]))]


if __name__ == "__main__":
    main([lns(build, decode, parts, begin, seed=1), lns(build, decode, parts, begin, seed=2)], "min")
