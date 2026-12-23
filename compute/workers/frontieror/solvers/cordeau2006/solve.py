"""Dial-a-ride: large neighbourhood search in compiled code, then set partitioning over all good routes seen.

A schedule is the least solution of B[j] >= B[i] + service + travel, ride and duration limits, all of the form
"not earlier than", so repeated forward passes either reach it or run past a time window.
"""
import math
import time

import numpy as np
from numba import njit
from ortools.sat.python import cp_model

from optkit import main

BIG = 1e5


@njit(cache=False)
def schedule(r, m, n, e, l, s, t, L, T, B):
    """Fill B for route r[0..m-1], depots included. False if no schedule exists."""
    for a in range(m):
        B[a] = e[r[a]]
    for _ in range(200):
        moved = False
        for a in range(m):
            if a:
                x = B[a - 1] + s[r[a - 1]] + t[r[a - 1], r[a]]
                if x > B[a]:
                    B[a] = x
            if B[a] > l[r[a]] + 1e-7:
                return False
        x = B[m - 1] - T
        if x > B[0] + 1e-7:
            B[0] = x
            moved = True
        for a in range(1, m - 1):
            u = r[a]
            if u <= n:
                for b in range(a + 1, m - 1):
                    if r[b] == u + n:
                        x = B[b] - L - s[u]
                        if x > B[a] + 1e-7:
                            B[a] = x
                            moved = True
                        break
        if not moved:
            return True
    return False


@njit(cache=False)
def cheapest(r, m, u, n, Q, q, e, l, s, t, L, T, B, tmp, limit):
    """Best insertion of user u into r: (extra cost, pickup position, drop-off position)."""
    best, bi, bj = limit, -1, -1
    v = u + n
    load = 0
    for i in range(1, m):  # pickup goes before r[i]
        load += q[r[i - 1]]
        if load + q[u] > Q:
            continue
        a, b = r[i - 1], r[i]
        if e[u] + s[u] + t[u, b] > l[b] + 1e-7 or e[a] + s[a] + t[a, u] > l[u] + 1e-7:
            continue
        cu = t[a, u] - t[a, b]
        ld = load + q[u]
        for j in range(i, m):  # drop-off goes before r[j]
            if j > i:
                ld += q[r[j - 1]]
                if ld > Q:
                    break
            if j == i:
                d = cu + t[u, v] + t[v, b]
            else:
                d = cu + t[u, b] + t[r[j - 1], v] + t[v, r[j]] - t[r[j - 1], r[j]]
            if d >= best - 1e-9:
                continue
            k = 0
            for a2 in range(m):
                if a2 == i:
                    tmp[k] = u
                    k += 1
                if a2 == j:
                    tmp[k] = v
                    k += 1
                tmp[k] = r[a2]
                k += 1
            if schedule(tmp, k, n, e, l, s, t, L, T, B):
                best, bi, bj = d, i, j
    return best, bi, bj


@njit(cache=False)
def lns(seed, iters, R, M, bestR, bestM, n, K, Q, q, e, l, s, t, L, T, T0, T1, pool, poolm, poolc, count):
    np.random.seed(seed)
    B, tmp = np.zeros(2 * n + 8), np.zeros(2 * n + 8, np.int64)
    out = np.zeros(n, np.int64)
    ins, pi, pj = np.zeros((n + 1, K)), np.zeros((n + 1, K), np.int64), np.zeros((n + 1, K), np.int64)
    C, CM = R.copy(), M.copy()

    def cost(R, M):
        c, have = 0.0, 0
        for k in range(K):
            for a in range(1, M[k]):
                c += t[R[k, a - 1], R[k, a]]
            have += (M[k] - 2) // 2
        return c + BIG * (n - have)
    cur, best = cost(C, CM), cost(bestR, bestM)
    for it in range(iters):
        temp = T0 * (T1 / T0) ** (it / iters)
        for k in range(K):
            M[k] = CM[k]
            for a in range(CM[k]):
                R[k, a] = C[k, a]
        where = np.full(n + 1, -1)
        for k in range(K):
            for a in range(1, M[k] - 1):
                if R[k, a] <= n:
                    where[R[k, a]] = k
        no = 0
        for u in range(1, n + 1):
            if where[u] < 0:
                out[no] = u
                no += 1
        want = min(n, no + np.random.randint(1, max(3, min(n, 4 + n // 4))))
        mode = np.random.randint(3)
        first = np.random.randint(1, n + 1)
        while no < want:
            if mode == 0 or no == 0:
                u = np.random.randint(1, n + 1) if no else first
                if where[u] < 0:
                    if no == 0:
                        first = np.random.randint(1, n + 1)
                    continue
            else:  # related in place and time to one already removed
                w = out[np.random.randint(no)]
                u, bs = -1, 1e18
                for x in range(1, n + 1):
                    if where[x] >= 0:
                        d = t[w, x] + t[w + n, x + n] + (0.3 * (abs(e[w] - e[x]) + abs(l[w + n] - l[x + n])) if mode == 1 else 0.0)
                        d *= 0.2 + np.random.random() * 1.8
                        if d < bs:
                            u, bs = x, d
            k = where[u]
            m2 = 0
            for a in range(M[k]):
                if R[k, a] != u and R[k, a] != u + n:
                    R[k, m2] = R[k, a]
                    m2 += 1
            M[k] = m2
            where[u] = -1
            out[no] = u
            no += 1
        for x in range(no):
            for k in range(K):
                ins[out[x], k], pi[out[x], k], pj[out[x], k] = cheapest(R[k], M[k], out[x], n, Q, q, e, l, s, t, L, T, B, tmp, BIG)
        noise = np.random.random() < 0.5
        regret = np.random.randint(1, 4)
        while no:
            bx, bk, bv = -1, -1, -1e18
            for x in range(no):
                u = out[x]
                a = b = c = BIG
                kk = -1
                for k in range(K):
                    d = ins[u, k]
                    if d < a:
                        c, b, a, kk = b, a, d, k
                    elif d < b:
                        c, b = b, d
                    elif d < c:
                        c = d
                if kk < 0:
                    continue
                val = -a if regret == 1 else (b - a if regret == 2 else b + c - 2 * a)
                if noise:
                    val += np.random.random() * 0.15 * abs(val) + np.random.random()
                if val > bv:
                    bx, bk, bv = x, kk, val
            if bx < 0:
                break
            u, k = out[bx], bk
            i, j, m = pi[u, k], pj[u, k], 0
            for a in range(M[k]):
                if a == i:
                    tmp[m] = u
                    m += 1
                if a == j:
                    tmp[m] = u + n
                    m += 1
                tmp[m] = R[k, a]
                m += 1
            for a in range(m):
                R[k, a] = tmp[a]
            M[k] = m
            no -= 1
            out[bx] = out[no]
            for x in range(no):
                w = out[x]
                ins[w, k], pi[w, k], pj[w, k] = cheapest(R[k], M[k], w, n, Q, q, e, l, s, t, L, T, B, tmp, BIG)
        new = cost(R, M)
        if new < cur + temp * -math.log(np.random.random() + 1e-300):
            if new < cur - 1e-7 or new > cur + 1e-7:
                for k in range(K):
                    if M[k] > 2:
                        c = 0.0
                        for a in range(1, M[k]):
                            c += t[R[k, a - 1], R[k, a]]
                        p = count[0] % len(poolm)
                        count[0] += 1
                        poolm[p], poolc[p] = M[k], c
                        for a in range(M[k]):
                            pool[p, a] = R[k, a]
            cur = new
            for k in range(K):
                CM[k] = M[k]
                for a in range(M[k]):
                    C[k, a] = R[k, a]
            if new < best - 1e-7:
                best = new
                for k in range(K):
                    bestM[k] = M[k]
                    for a in range(M[k]):
                        bestR[k, a] = R[k, a]
    return best


def prepare(d):
    n, N = d["num_users"], d["num_nodes"]
    nodes = sorted(d["nodes"], key=lambda x: x["node_id"])
    x, y = (np.array([v[c] for v in nodes], float) for c in "xy")
    p = {"n": n, "K": d["num_vehicles"], "Q": d["vehicle_capacity"], "L": float(d["maximum_ride_time"]),
         "T": float(d["maximum_route_duration"]), "t": np.hypot(x[:, None] - x, y[:, None] - y),
         "e": np.array([v["earliest_time"] for v in nodes], float), "l": np.array([v["latest_time"] for v in nodes], float),
         "s": np.array([v["service_duration"] for v in nodes], float), "q": np.array([v["load"] for v in nodes], np.int64)}
    assert N == 2 * n + 2
    e, l, s, t = p["e"], p["l"], p["s"], p["t"]
    for u in range(1, n + 1):  # tighten windows by the ride limits and the depot
        v = u + n
        for _ in range(3):
            e[u] = max(e[u], e[0] + t[0, u], e[v] - p["L"] - s[u])
            l[u] = min(l[u], l[v] - s[u] - t[u, v])
            e[v] = max(e[v], e[u] + s[u] + t[u, v])
            l[v] = min(l[v], l[u] + s[u] + p["L"], l[N - 1] - s[v] - t[v, N - 1])
    return p


def answer(p, routes):
    n, t = p["n"], p["t"]
    service, rides, total = {}, {}, 0.0
    routes = [list(map(int, r)) for r in routes] + [[0, 2 * n + 1]] * (p["K"] - len(routes))
    for k, r in enumerate(routes):
        B = np.zeros(len(r))
        assert schedule(np.array(r), len(r), n, p["e"], p["l"], p["s"], t, p["L"], p["T"], B)
        for a, u in enumerate(r):
            service[f"depot_start_{k}" if a == 0 else f"depot_end_{k}" if a == len(r) - 1 else str(u)] = float(B[a])
        total += sum(t[a, b] for a, b in zip(r, r[1:]))
    for u in range(1, n + 1):
        rides[str(u)] = service[str(u + n)] - service[str(u)] - float(p["s"][u])
    return float(total), {"objective_value": float(total), "routes": {str(k): r for k, r in enumerate(routes)},
                          "service_times": service, "ride_times": rides}


def partition(p, pool, seconds, hint):
    m = cp_model.CpModel()
    keys = list(pool)
    x = [m.new_bool_var("") for _ in keys]
    cover = [[] for _ in range(p["n"] + 1)]
    for v, users in zip(x, keys):
        for u in users:
            cover[u].append(v)
        m.add_hint(v, users in hint)
    for c in cover[1:]:
        m.add_exactly_one(c)
    m.add(sum(x) <= p["K"])
    m.minimize(sum(v * int(round(pool[k][0] * 1e4)) for v, k in zip(x, keys)))
    s = cp_model.CpSolver()
    s.parameters.max_time_in_seconds, s.parameters.num_workers = seconds, 1
    if s.solve(m) in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return [pool[k][1] for v, k in zip(x, keys) if s.value(v)]


def search(seed):
    def work(p, report, deadline):
        n, K, N = p["n"], p["K"], 2 * p["n"] + 2
        R = np.zeros((K, N + 2), np.int64)
        R[:, 1] = N - 1
        M = np.full(K, 2)
        best, bestM = R.copy(), M.copy()
        args = (n, K, p["Q"], p["q"], p["e"], p["l"], p["s"], p["t"], p["L"], p["T"])
        size = 60000
        buf, bm, bc, count = np.zeros((size, N + 2), np.int64), np.zeros(size, np.int64), np.zeros(size), np.zeros(1, np.int64)
        pool, iters, round_, scale = {}, 200, 0, float(p["t"].mean())
        while time.time() < deadline - 1:
            t0 = time.time()
            count[0] = 0
            if round_ % 4 == 3:  # restart from nothing now and then, so that the pool stays varied
                R[:, 1], M[:] = N - 1, 2
            else:
                R[:], M[:] = best, bestM
            c = lns(seed * 1000 + round_, iters, R, M, best, bestM, *args, 0.06 * scale, 0.002 * scale, buf, bm, bc, count)
            for a in range(min(size, int(count[0]))):
                r = buf[a, :bm[a]]
                key = frozenset(int(u) for u in r if 1 <= u <= n)
                if key not in pool or bc[a] < pool[key][0] - 1e-9:
                    pool[key] = float(bc[a]), r.copy()
            spent = time.time() - t0
            if c < BIG:
                report(*answer(p, [best[k, :bestM[k]] for k in range(K) if bestM[k] > 2]))
                if round_ >= 2 and deadline - time.time() > 3:
                    if len(pool) > 40000:
                        pool = dict(sorted(pool.items(), key=lambda kv: kv[1][0] / len(kv[0]))[:30000])
                    hint = {frozenset(int(u) for u in best[k, :bestM[k]] if 1 <= u <= n) for k in range(K)}
                    got = partition(p, pool, min(6, deadline - time.time() - 2), hint)
                    if got:
                        value, solution = answer(p, got)
                        if value < c - 1e-6:
                            report(value, solution)
                            best[:, 1], bestM[:] = N - 1, 2
                            for k, r in enumerate(got):
                                best[k, :len(r)], bestM[k] = r, len(r)
            round_ += 1
            iters = max(200, int(iters * min(4, 5 / max(spent, 0.05))))
            iters = max(50, int(min(iters, iters * (deadline - 1.5 - time.time()) / 5)))
    work.__name__ = f"lns{seed}"
    return work


if __name__ == "__main__":
    main([search(1), search(2)], "min", prepare=prepare)
