"""Last-mile shuttles: a minute-by-minute model of departures, boardings, queues and idle vehicles.

Vehicles are identical, so the model only counts them and the timetable is handed out first come, first served.
Two workers anneal the list of departures in compiled code, a third improves the best timetables with the exact model.
"""
import math
import time

import numpy as np
from numba import njit

from intmodel import Mip, lns
from optkit import main, spare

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


@njit(cache=False)
def value(T, R, m, stops, ride, size, dur, come, cap, M, last, ww, rw, lam, queue, after, load, occ):
    """Cost of departures sorted by time. Full vehicles leave behind those who are served again soonest."""
    J = come.shape[1]
    nxt = queue
    for j in range(J):
        nxt[j] = last + 60
    for a in range(m - 1, -1, -1):
        r = R[a]
        for p in range(size[r]):
            after[a, p] = nxt[stops[r, p]]
        for p in range(size[r]):
            nxt[stops[r, p]] = T[a]
    for t in range(last + 1):
        occ[t] = 0
    for a in range(m):
        occ[T[a]] += 1
        if T[a] + dur[R[a]] <= last:
            occ[T[a] + dur[R[a]]] -= 1
    over, busy = 0, 0
    for t in range(last + 1):
        busy += occ[t]
        if busy > M:
            over += busy - M
    cost, waiting, a = 0, 0, 0
    for j in range(J):
        queue[j] = 0
    for t in range(last + 1):
        for j in range(J):
            queue[j] += come[t, j]
            waiting += come[t, j]
        while a < m and T[a] == t:
            r, room = R[a], cap
            for p in range(size[r]):
                load[a, p] = 0
            total = 0
            for p in range(size[r]):
                total += queue[stops[r, p]]
            if total <= room:
                for p in range(size[r]):
                    q = queue[stops[r, p]]
                    load[a, p] = q
                    cost += rw * q * ride[r, p]
                    queue[stops[r, p]] = 0
                waiting -= total
            else:
                waiting -= room
                while room:
                    best = -1
                    for p in range(size[r]):
                        if load[a, p] == 0 and queue[stops[r, p]] and (best < 0 or ww * after[a, p] - rw * ride[r, p] >
                                                                      ww * after[a, best] - rw * ride[r, best]):
                            best = p
                    if best < 0:
                        break
                    j = stops[r, best]
                    q = min(room, queue[j])
                    load[a, best] = q
                    cost += rw * q * ride[r, best]
                    queue[j] -= q
                    room -= q
            a += 1
        cost += ww * waiting if t < last else 0
    return cost + lam * over + 60 * ww * waiting, over + waiting


@njit(cache=False)
def anneal(seed, iters, T, R, m, bT, bR, bm, stops, ride, size, dur, come, cap, M, last, ww, rw, hot, cold):
    np.random.seed(seed)
    K, J, room = len(size), come.shape[1], len(T)
    queue, after, load = np.zeros(J, np.int64), np.zeros((room, stops.shape[1]), np.int64), np.zeros((room, stops.shape[1]), np.int64)
    occ, T2, R2 = np.zeros(last + 2, np.int64), T.copy(), R.copy()
    lam = 3 * ww * cap
    cur, bad = value(T, R, m, stops, ride, size, dur, come, cap, M, last, ww, rw, lam, queue, after, load, occ)
    best = 1 << 60
    if bm:
        best, bad = value(bT, bR, bm, stops, ride, size, dur, come, cap, M, last, ww, rw, lam, queue, after, load, occ)
        if bad:
            best = 1 << 60
    for it in range(iters):
        temp = hot * (cold / hot) ** (it / iters)
        if it % 1000 == 0:  # too many vehicles at once cost little at first and a lot at the end
            lam = int(ww * cap * (0.3 + 3 * it / iters)) + 1
            cur, bad = value(T, R, m, stops, ride, size, dur, come, cap, M, last, ww, rw, lam, queue, after, load, occ)
        for a in range(m):
            T2[a], R2[a] = T[a], R[a]
        m2, u = m, np.random.random()
        if m == 0 or (u < 0.1 and m < room - 1):
            T2[m], R2[m] = np.random.randint(last + 1), np.random.randint(K)
            m2 = m + 1
        elif u < 0.2:
            a = np.random.randint(m)
            m2 = m - 1
            T2[a], R2[a] = T2[m2], R2[m2]
            if m2 and np.random.random() < 0.5:  # a neighbour in time takes over
                b = min(m2 - 1, max(0, a + np.random.randint(-3, 3)))
                R2[b] = np.random.randint(K)
        elif u < 0.5:
            a = np.random.randint(m)
            T2[a] += np.random.randint(-6, 7) if np.random.random() < 0.5 else 2 * np.random.randint(0, 2) - 1
        elif u < 0.7:
            R2[np.random.randint(m)] = np.random.randint(K)
        elif u < 0.8:
            a = np.random.randint(m)
            b = min(m - 1, a + np.random.randint(1, 6))
            R2[a], R2[b] = R2[b], R2[a]
        elif u < 0.9:
            a = np.random.randint(m)
            T2[a] += np.random.randint(-4, 5)
            R2[a] = np.random.randint(K)
        else:
            a = np.random.randint(m)
            b, s = min(m, a + np.random.randint(2, 12)), 2 * np.random.randint(0, 2) - 1
            for i in range(a, b):
                T2[i] += s
        for a in range(m2):
            T2[a] = min(last, max(0, T2[a]))
        for a in range(1, m2):  # nearly sorted already
            t, r, b = T2[a], R2[a], a - 1
            while b >= 0 and T2[b] > t:
                T2[b + 1], R2[b + 1] = T2[b], R2[b]
                b -= 1
            T2[b + 1], R2[b + 1] = t, r
        new, bad = value(T2, R2, m2, stops, ride, size, dur, come, cap, M, last, ww, rw, lam, queue, after, load, occ)
        if new <= cur or np.random.random() < math.exp((cur - new) / temp):
            cur, m = new, m2
            T, T2, R, R2 = T2, T, R2, R
            if bad == 0 and new < best:
                best, bm = new, m
                for a in range(m):
                    bT[a], bR[a] = T[a], R[a]
    return bm, best


def walk(seed, heat):
    def work(d, report, deadline):
        m, x, load = build(d)
        J, last, come = setup(d)
        width, routes = max(len(r["stops"]) for r in d["routes"]), d["routes"]
        stops, ride = (np.zeros((len(routes), width), np.int64) for _ in range(2))
        for k, r in enumerate(routes):
            stops[k, :len(r["stops"])], ride[k, :len(r["stops"])] = r["stops"], r["ride_times"]
        size, dur = np.array([len(r["stops"]) for r in routes]), np.array([r["duration"] for r in routes])
        args = stops, ride, size, dur, come.astype(np.int64), d["capacity"], d["fleet_size"], last, d["wait_weight"], d["ride_weight"]
        room = int(d["fleet_size"] * (last / dur.min() + 1)) + 20
        T, R, bT, bR = (np.zeros(room, np.int64) for _ in range(4))
        bm, iters, turn, top = 0, 2000, 0, 1 << 60
        unit = float(d["capacity"] * d["wait_weight"])
        h = m.highs(relaxed=True)
        ids = np.array(list(x.values()), np.int32)

        def send():
            """Best passengers for these departures, from the exact model with the departures fixed."""
            count = {}
            onboard = np.zeros((room, width), np.int64)
            value(bT, bR, bm, *args, 1, np.zeros(J, np.int64), np.zeros((room, width), np.int64), onboard, np.zeros(last + 2, np.int64))
            used = onboard[:bm].sum(1) > 0
            for t, k in zip(bT[:bm][used], bR[:bm][used]):
                count[int(k), int(t)] = count.get((int(k), int(t)), 0) + 1
            n = np.array([float(count.get(key, 0)) for key in x])
            h.changeColsBounds(len(ids), ids, n, n)
            h.run()
            z = np.array(h.getSolution().col_value)
            got = decode(d, z, x, load)
            if got:
                report(*got, state=z)
            return got[0] if got else 1 << 60
        while time.time() < deadline - 1:
            t0 = time.time()
            hot, warm = 4 * unit, turn % 3 != 0
            m0 = bm if warm else 0
            T[:m0], R[:m0] = bT[:m0], bR[:m0]
            bm, best = anneal(seed * 1000 + turn, iters, T, R, m0, bT, bR, bm, *args, hot * heat * (0.25 if warm else 1), 0.05 * unit)
            if best < top:
                top = best
                send()
            news = report.news()
            if news and news[0] < top:
                trips = sorted((t, k) for (k, t), v in x.items() for _ in range(int(round(news[1][v]))))
                bm, top = len(trips), news[0]
                for a, (t, k) in enumerate(trips):
                    bT[a], bR[a] = t, k
            turn += 1
            spent = time.time() - t0
            iters = max(1000, int(iters * min(5, min(6, (deadline - 1 - time.time()) * 0.9) / max(spent, 0.02))))
    work.__name__ = f"walk{seed}"
    return work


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
    main([walk(1, 1.0), walk(2, 0.4), spare(lns(build, decode, parts, begin))], "min", margin=4.0)
