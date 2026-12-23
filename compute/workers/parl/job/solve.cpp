// Elf Calculator solver: pool-based search. Reads puzzles.csv-like lines from stdin
// in a simple preprocessed format: id L ns s1..sn nt t1..tn ; writes id<TAB>json program.
#include <bits/stdc++.h>
using namespace std;
typedef unsigned long long u64;
typedef unsigned __int128 u128;
static const int NR = 48;

struct Node { char op; int a, b; u64 v; int reg; }; // op 0 = leaf (reg)
struct Plan { vector<Node> n; int root = -1; };

struct Solver {
    u64 L;
    u64 reg[NR]; bool def[NR]; long long used[NR]; long long clk = 0;
    vector<array<int,4>> prog;
    unordered_set<u64> covered;
    // pool lookup
    unordered_map<u64,int> P;               // value -> reg
    struct R1 { char op; int i, j; };
    unordered_map<u64,R1> V1;               // value -> recipe from two pool regs
    vector<u64> S; vector<char> Sc; unordered_set<u64> Sset;         // sorted values with cost 0/1
    mt19937_64 rng; vector<u64> hubs; int boot = getenv("BOOT") ? atoi(getenv("BOOT")) : 0; double bootFrac = getenv("BF") ? atof(getenv("BF")) : 0.5; unordered_set<u64> isTarget; bool keepT = getenv("KT") != nullptr; bool keepH = getenv("KH") != nullptr; unordered_set<u64> isHub; bool keepHP = getenv("KHP") != nullptr; bool hubProd(u64 v) { for (u64 h : hubs) { if (h < 2) continue; u64 q = (v + h / 2) / h; u64 m = q * h; u64 d = m > v ? m - v : v - m; if (d < 16384 && isHub.count(q)) return true; for (u64 dq : {q - 1, q + 1}) if (isHub.count(dq)) { u64 mm = dq * h; u64 dd = mm > v ? mm - v : v - mm; if (dd < 16384) return true; } } return false; }
    struct HRec { char op; u64 x, y; bool xfirst; };
    vector<pair<u64,uint32_t>> H; vector<HRec> HR; bool useH = true;
    // cost of v using P, V1 and H (0,1,2) or 9
    int c012(u64 v) { int c = c01(v); if (c <= 1) return c; auto it = lower_bound(H.begin(), H.end(), make_pair(v, (uint32_t)0)); return (it != H.end() && it->first == v) ? 2 : 9; }
    int leaf2(Plan& p, u64 v) {
        if (c01(v) <= 1) return leaf(p, v);
        auto it = lower_bound(H.begin(), H.end(), make_pair(v, (uint32_t)0));
        HRec& r = HR[it->second];
        int a = leaf(p, r.x), b = leaf(p, r.y);
        return r.xfirst ? bin(p, r.op, a, b, v) : bin(p, r.op, b, a, v);
    }
    double noise = 0;

    void rebuild() {
        P.clear(); V1.clear();
        vector<int> rs;
        for (int r = 0; r < NR; r++) if (def[r]) { if (!P.count(reg[r])) { P[reg[r]] = r; rs.push_back(r);} }
        V1.reserve(rs.size()*rs.size()*3);
        for (int i : rs) for (int j : rs) {
            u64 a = reg[i], b = reg[j];
            auto put = [&](u64 v, char op) { if (v >= 1 && v <= L && !P.count(v) && !V1.count(v)) V1[v] = {op, i, j}; };
            if (i <= j) { if (a <= L - b) put(a + b, '+'); u128 p = (u128)a * b; if (p <= L) put((u64)p, '*'); }
            if (a > b) put(a - b, '-');
            if (a % b == 0) put(a / b, '/');
        }
        // cost-2 layer: v1 op p
        H.clear(); HR.clear();
        if (useH) {
            vector<pair<u64,int>> vs; for (auto& kv : P) vs.push_back({kv.first, kv.second});
            for (auto& kv : V1) {
                u64 x = kv.first;
                for (auto& pq : vs) {
                    u64 y = pq.first;
                    auto put = [&](u64 v, char op, bool xfirst) { if (v >= 1 && v <= L) { H.push_back({v, (uint32_t)HR.size()}); HR.push_back({op, x, y, xfirst}); } };
                    if (x <= L - y) put(x + y, '+', true);
                    u128 pr = (u128)x * y; if (pr <= L) put((u64)pr, '*', true);
                    if (x > y) put(x - y, '-', true); else if (y > x) put(y - x, '-', false);
                    if (x % y == 0) put(x / y, '/', true); if (y % x == 0) put(y / x, '/', false);
                }
            }
            sort(H.begin(), H.end());
            size_t w = 0; for (size_t i = 0; i < H.size(); i++) if (!w || H[w-1].first != H[i].first) H[w++] = H[i];
            H.resize(w);
        }
        S.clear(); Sc.clear();
        vector<pair<u64,char>> t;
        for (auto& kv : P) t.push_back({kv.first, 0});
        for (auto& kv : V1) t.push_back({kv.first, 1});
        sort(t.begin(), t.end());
        for (auto& x : t) { S.push_back(x.first); Sc.push_back(x.second); }
        Sset.clear(); Sset.reserve(S.size() * 2); for (u64 x : S) Sset.insert(x);
    }
    // cost of value with cost<=1
    int c01(u64 v) { if (P.count(v)) return 0; if (V1.count(v)) return 1; return 9; }
    int leaf(Plan& p, u64 v) { // add node for value with cost<=1
        auto it = P.find(v);
        if (it != P.end()) { p.n.push_back({0, -1, -1, v, it->second}); return p.n.size() - 1; }
        auto& r = V1[v];
        int a = (int)p.n.size(); p.n.push_back({0, -1, -1, reg[r.i], r.i});
        int b = (int)p.n.size(); p.n.push_back({0, -1, -1, reg[r.j], r.j});
        p.n.push_back({r.op, a, b, v, -1}); return p.n.size() - 1;
    }
    int bin(Plan& p, char op, int a, int b, u64 v) { p.n.push_back({op, a, b, v, -1}); return p.n.size() - 1; }
    bool ok(u64 v) { return v >= 1 && v <= L; }

    // exact search, cost <= 3 using S. Returns cost, fills plan when build=true.
    // shapes: 0,1 ; x op y with x,y in S (cost cx+cy+1)
    int exact3(u64 v, Plan* p, int* out, int maxc = 3) {
        int c = c01(v);
        if (c <= 1) { if (p) *out = leaf(*p, v); return c; }
        if (maxc < 2) return 9;
        // cost 2: s op q, s in V1 (1) and q in P (0) or both P handled above
        int best = 9; u64 bx = 0, by = 0; char bop = 0;
        auto consider = [&](u64 x, u64 y, char op) {
            int cx = c01(x), cy = c01(y); if (cx > 1 || cy > 1) return;
            int cc = cx + cy + 1 - ((x == y && cx == 1) ? 1 : 0);
            if (cc < best) { best = cc; bx = x; by = y; bop = op; }
        };
        for (auto& kv : P) {
            u64 q = kv.first;
            if (v > q) consider(v - q, q, '+');
            if (v <= L - q) consider(v + q, q, '-');
            if (q > v) consider(q, q - v, '-');
            if (v % q == 0) consider(v / q, q, '*');
            u128 m = (u128)v * q; if (m <= L) consider((u64)m, q, '/');
            if (q % v == 0) consider(q, q / v, '/');
            if (best == 2) break;
        }
        if (best > 2 && maxc >= 3) {
            for (auto& kv : V1) {
                u64 q = kv.first;
                if (v > q) consider(v - q, q, '+');
                if (v <= L - q) consider(v + q, q, '-');
                if (q > v) consider(q, q - v, '-');
                if (v % q == 0) consider(v / q, q, '*');
                u128 m = (u128)v * q; if (m <= L) consider((u64)m, q, '/');
                if (q % v == 0) consider(q, q / v, '/');
                if (best <= 3) break;
            }
        }
        if (best > maxc) return 9;
        if (p) { int a = leaf(*p, bx); int b = (bx == by) ? a : leaf(*p, by); *out = bin(*p, bop, a, b, v); }
        return best;
    }

    double ka = getenv("KA") ? atof(getenv("KA")) : 2.0, kb = getenv("KB") ? atof(getenv("KB")) : 0.12;
    double est(u64 v) { int c = c012(v); if (c <= 2) return c; return ka + log2((double)v) * kb; }
    struct Cand { double e, base; int kind; u64 a, b, r; bool neg; char op = 0, op2 = 0; };
    vector<Cand> gather(u64 t) {
        vector<Cand> cs;
        auto cand = [&](double base, u64 r, int k, u64 a, u64 b, bool ng) {
            if (r && r >= t / 2) return;
            double e = base + (r ? 1 + est(r) : 0);
            if (noise > 0) e += noise * (double)(rng() % 1000) / 1000.0;
            cs.push_back({e, base, k, a, b, r, ng});
        };
        auto near = [&](u64 x, auto f) {
            auto it = lower_bound(H.begin(), H.end(), make_pair(x, (uint32_t)0));
            if (it != H.end()) f(it->first); if (it != H.begin()) f(prev(it)->first);
        };
        near(t, [&](u64 h) { int ch = c012(h); if (h < t) cand(ch, t - h, 1, h, 0, false); else if (h > t) cand(ch, h - t, 1, h, 0, true); });
        {
            size_t pos = lower_bound(S.begin(), S.end(), t) - S.begin();
            for (size_t q = (pos ? pos - 1 : 0); q < min(S.size(), pos + 1); q++) { u64 h = S[q]; if (h < t) cand(Sc[q], t - h, 1, h, 0, false); else if (h > t) cand(Sc[q], h - t, 1, h, 0, true); }
        }
        for (size_t k = 0; k < S.size(); k++) {
            u64 a = S[k]; if (a < 2) continue;
            u64 b0 = t / a; if (b0 < 2) break;
            auto f = [&](u64 b) {
                if (b < 2) return; u128 ab = (u128)a * b; if (ab > L) return;
                u64 m = (u64)ab; double base = Sc[k] + c012(b) + 1;
                if (m <= t) cand(base, t - m, 2, a, b, false); else cand(base, m - t, 2, a, b, true);
            };
            near(b0, f);
            size_t pos = lower_bound(S.begin(), S.end(), b0) - S.begin();
            if (pos < S.size()) f(S[pos]); if (pos) f(S[pos - 1]);
            if (scanD) { // scan the window of H where the remainder stays below D, keep exact hits
                u64 lo = t > scanD ? (t - scanD) / a : 0, hi = (t + scanD) / a + 1;
                auto it = lower_bound(H.begin(), H.end(), make_pair(lo, (uint32_t)0));
                for (int n = 0; it != H.end() && it->first <= hi && n < scanCap; ++it, ++n) {
                    u64 b = it->first; if (b < 2) continue; u128 ab = (u128)a * b; if (ab > L) break;
                    u64 m = (u64)ab, r = m <= t ? t - m : m - t;
                    if (r && c012(r) <= 2) cand(Sc[k] + 2 + 1, r, 2, a, b, m > t);
                }
            }
        }
        if (useQ) for (size_t k = 0; k < S.size(); k++) {
            u64 a = S[k]; if (a < qmin || a > t / 2) continue;
            for (int up = 0; up < 2; up++) {
                u64 q = t / a + up; u128 qa = (u128)q * a; if (qa > L || q < 2) continue;
                u64 m = (u64)qa; u64 r = m <= t ? t - m : m - t;
                if (r && r >= t / 2) continue;
                double e = Sc[k] + 1 + est(q) + (r ? 1 + est(r) : 0);
                if (noise > 0) e += noise * (double)(rng() % 1000) / 1000.0;
                cs.push_back({e, (double)Sc[k] + 1, 3, a, q, r, m > t});
            }
        }
        sort(cs.begin(), cs.end(), [](const Cand& x, const Cand& y) { return x.e < y.e; });
        return cs;
    }
    u64 scanD = getenv("SD") ? (1ULL << atoi(getenv("SD"))) : 0; int scanCap = getenv("SCAP") ? atoi(getenv("SCAP")) : 64;
    bool useQ = !getenv("NOQ"); u64 qmin = getenv("QMIN") ? atoll(getenv("QMIN")) : 64;
    bool hhOn = getenv("HH") != nullptr; double hhMin = getenv("HHMIN") ? atof(getenv("HHMIN")) : 5; int hhDepth = getenv("HHD") ? atoi(getenv("HHD")) : 0;
    // exact search t = (u iop w) oop v with u, w, v from S (cost <= 1 each)
    struct E5 { int c = 99; u64 u, w, v; char iop, oop; bool vfirst; };
    E5 exact5(u64 t, int bound) {
        E5 b; size_t n = S.size();
        auto cs = [&](u64 x) { return (int)(P.count(x) ? 0 : 1); };
        for (size_t vi = 0; vi < n; vi++) {
            u64 v = S[vi]; int cv = Sc[vi];
            u64 Xs[6]; char os[6]; bool vf[6]; int nx = 0;
            if (v < t) { Xs[nx] = t - v; os[nx] = '+'; vf[nx++] = false; }
            if (t <= L - v) { Xs[nx] = t + v; os[nx] = '-'; vf[nx++] = false; }
            if (v > t) { Xs[nx] = v - t; os[nx] = '-'; vf[nx++] = true; }
            if (v > 1 && t % v == 0) { Xs[nx] = t / v; os[nx] = '*'; vf[nx++] = false; }
            if (v > 1 && (u128)t * v <= L) { Xs[nx] = t * v; os[nx] = '/'; vf[nx++] = false; }
            if (v > t && v % t == 0) { Xs[nx] = v / t; os[nx] = '/'; vf[nx++] = true; }
            for (int q = 0; q < nx; q++) {
                u64 X = Xs[q]; if (X < 1 || X > L) continue;
                if (Sset.count(X)) continue; // cheaper forms are found elsewhere
                // X = u + w (two pointers)
                size_t i = 0, j = upper_bound(S.begin(), S.end(), X) - S.begin();
                while (j > 0 && i < j) {
                    u64 s2 = S[i] + S[j - 1];
                    if (S[j - 1] >= X) { j--; continue; }
                    if (s2 == X) { int c = Sc[i] + Sc[j - 1] + cv + 2; if (c < b.c) b = {c, S[i], S[j - 1], v, '+', os[q], vf[q]}; i++; }
                    else if (s2 < X) i++; else j--;
                }
                for (size_t ui = 0; ui < n; ui++) {
                    u64 u = S[ui];
                    if (u > X && Sset.count(u - X)) { int c = Sc[ui] + cs(u - X) + cv + 2; if (c < b.c) b = {c, u, u - X, v, '-', os[q], vf[q]}; }
                    if (u > 1 && X % u == 0 && Sset.count(X / u)) { int c = Sc[ui] + cs(X / u) + cv + 2; if (c < b.c) b = {c, u, X / u, v, '*', os[q], vf[q]}; }
                    if (u > X && u % X == 0 && Sset.count(u / X)) { int c = Sc[ui] + cs(u / X) + cv + 2; if (c < b.c) b = {c, u, u / X, v, '/', os[q], vf[q]}; }
                }
                if (b.c <= bound - 1) return b;
            }
        }
        return b;
    }
    bool e5On = getenv("E5") != nullptr; int e5Depth = getenv("E5D") ? atoi(getenv("E5D")) : 1; double e5Bits = getenv("E5B") ? atof(getenv("E5B")) : 46;
    struct Memo { double cost; int which; Cand c; };
    unordered_map<u64, Memo> memo;
    int beamK[4] = {8, 4, 2, 1}; void setK() { if (getenv("BK")) sscanf(getenv("BK"), "%d,%d,%d,%d", &beamK[0], &beamK[1], &beamK[2], &beamK[3]); }
    double cost(u64 t, int depth) {
        int c = c012(t); if (c <= 2) return c;
        auto it = memo.find(t); if (it != memo.end()) return it->second.cost;
        Memo m{1e18, -1, {}};
        if (exact3(t, nullptr, nullptr, 3) == 3) m = {3, 0, {}};
        auto cs = gather(t);
        int K = beamK[min(depth, 3)];
        for (int i = 0; i < (int)cs.size() && i < K; i++) {
            Cand& x = cs[i];
            if (x.base >= m.cost) continue;
            double v = x.base + (x.kind == 3 ? cost(x.b, depth + 1) : 0) + (x.r ? 1 + cost(x.r, depth + 1) : 0);
            if (v < m.cost) m = {v, 1, x};
        }
        if (hhOn && m.cost > hhMin && depth <= hhDepth && t >= 4) {
            // exact: t = h1 op h2 with h1, h2 of cost <= 2
            double bc = m.cost; u64 x1 = 0, x2 = 0; char op = 0;
            for (auto& e : H) {
                u64 h = e.first; int ch = 2;
                auto tryv = [&](u64 y, char o, bool hfirst) {
                    int cy = c012(y); if (cy > 2) return;
                    double c = ch + cy + 1 - ((y == h) ? ch : 0);
                    if (c < bc) { bc = c; op = o; if (hfirst) { x1 = h; x2 = y; } else { x1 = y; x2 = h; } }
                };
                if (h < t) tryv(t - h, '+', true);
                else if (h > t && h - t <= L) tryv(h - t, '-', true);
                if (t % h == 0 && h > 1) tryv(t / h, '*', true);
                if (h > t && h % t == 0) tryv(h / t, '/', true);
                u128 m2 = (u128)t * h; if (m2 <= L && h > 1) tryv((u64)m2, '/', false);
                if (bc <= 3) break;
            }
            if (op && bc < m.cost) { Cand c{bc, bc, 4, x1, x2, 0, false}; c.op = op; m = {bc, 1, c}; }
        }
        if (e5On && m.cost > 5 && depth <= e5Depth && log2((double)t) <= e5Bits) {
            E5 e = exact5(t, (int)m.cost);
            if (e.c < 99 && e.c < m.cost) { Cand c{(double)e.c, (double)e.c, 5, e.u, e.w, e.v, e.vfirst}; c.op = e.iop; c.op2 = e.oop; m = {(double)e.c, 1, c}; }
        }
        if (m.which < 0) m.cost = 3 + log2((double)t);   // fallback path
        memo[t] = m; return m.cost;
    }
    int plan(u64 t, Plan& p, int depth) {
        if (depth == 0) memo.clear();
        int c = c012(t);
        if (c <= 2) return leaf2(p, t);
        cost(t, depth);
        Memo m = memo[t]; int out;
        if (m.which == 0) { exact3(t, &p, &out, 3); return out; }
        if (m.which < 0) {
            u64 a = 0; { size_t k = upper_bound(S.begin(), S.end(), t - 1) - S.begin(); if (k) a = S[k - 1]; if (a < 2) a = 0; }
            if (a == 0) {
                int r1; exact3(1, &p, &r1, 1);
                if (t == 1) return r1;
                int two = bin(p, '+', r1, r1, 2);
                if (t == 2) return two;
                int h = plan(t / 2, p, depth + 1);
                int d = bin(p, '*', h, two, (t / 2) * 2);
                return (t % 2) ? bin(p, '+', d, r1, t) : d;
            }
            u64 q = t / a, r = t % a;
            int an = leaf(p, a);
            int mm = (q == 1) ? an : bin(p, '*', plan(q, p, depth + 1), an, q * a);
            if (r == 0) return mm;
            return bin(p, '+', mm, plan(r, p, depth + 1), t);
        }
        Cand& x = m.c; int y;
        if (x.kind == 5) { if (getenv("DBG")) fprintf(stderr, "K5 t=%llu u=%llu w=%llu v=%llu %c %c %d c=%d %d %d\n", t, x.a, x.b, x.r, x.op, x.op2, x.neg, c012(x.a), c012(x.b), c012(x.r)); int un = leaf2(p, x.a); int wn = (x.a == x.b) ? un : leaf2(p, x.b);
            u64 X; switch (x.op) { case '+': X = x.a + x.b; break; case '-': X = x.a - x.b; break; case '*': X = x.a * x.b; break; default: X = x.a / x.b; }
            int xn = bin(p, x.op, un, wn, X); int vn = leaf2(p, x.r);
            return x.neg ? bin(p, x.op2, vn, xn, t) : bin(p, x.op2, xn, vn, t); }
        if (x.kind == 4) { int an = leaf2(p, x.a); int bn = (x.a == x.b) ? an : leaf2(p, x.b); return bin(p, x.op, an, bn, t); }
        if (x.kind == 3) { int an = leaf2(p, x.a); int qn = plan(x.b, p, depth + 1); y = bin(p, '*', qn, an, x.a * x.b); }
        else if (x.kind == 1) y = leaf2(p, x.a);
        else { int an = leaf2(p, x.a); int bn = (x.a == x.b) ? an : leaf2(p, x.b); y = bin(p, '*', an, bn, x.a * x.b); }
        if (x.r == 0) return y;
        int rn = plan(x.r, p, depth + 1);
        return bin(p, x.neg ? '-' : '+', y, rn, t);
    }

    // emit plan into registers
    vector<int> pins; double bigcut = getenv("BC") ? atof(getenv("BC")) : 0;
    int alloc(vector<char>& pinned) {
        int bestr = -1; long long bu = LLONG_MAX;
        double lb = log2((double)L);
        for (int r = 0; r < NR; r++) {
            if (pinned[r]) continue; if (!def[r]) return r;
            double b = log2((double)reg[r]);
            long long key = used[r] - (b > lb - bigcut ? 1000000000LL : 0) + (keepT && isTarget.count(reg[r]) ? 4000000000LL : 0) + (keepH && isHub.count(reg[r]) ? 4000000000LL : 0) + (keepHP && hubProd(reg[r]) ? 2000000000LL : 0);
            if (key < bu) { bu = key; bestr = r; }
        }
        return bestr;
    }
    void emit(Plan& p, int root) {
        // A register stays pinned while some pending parent still needs the value it holds.
        int n = p.n.size();
        vector<int> regOf(n, -1), refs(n, 0); vector<char> seen(n, 0);
        function<void(int)> cnt = [&](int x) { if (seen[x]++) return; if (p.n[x].op) { refs[p.n[x].a]++; refs[p.n[x].b]++; cnt(p.n[x].a); cnt(p.n[x].b); } };
        cnt(root); refs[root]++;
        vector<int> pc(NR, 0);
        for (int x = 0; x < n; x++) if (seen[x] && !p.n[x].op) pc[p.n[x].reg] += refs[x];
        auto pinned = [&]() { vector<char> v(NR); for (int r = 0; r < NR; r++) v[r] = pc[r] > 0; return v; };
        function<int(int)> go = [&](int x) -> int {
            if (regOf[x] >= 0) return regOf[x];
            Node& nd = p.n[x];
            if (!nd.op) { assert(def[nd.reg] && reg[nd.reg] == nd.v); used[nd.reg] = ++clk; return regOf[x] = nd.reg; }
            for (int r = 0; r < NR; r++) if (def[r] && reg[r] == nd.v) { pc[r] += refs[x]; used[r] = ++clk; return regOf[x] = r; }
            int ra = go(nd.a); int rb = go(nd.b);
            auto pv = pinned(); int d = alloc(pv);
            assert(d >= 0);
            prog.push_back({nd.op, ra, rb, d});
            pc[ra]--; pc[rb]--;
            reg[d] = nd.v; def[d] = true; used[d] = ++clk; used[ra] = used[rb] = clk;
            covered.insert(nd.v);
            pc[d] += refs[x];
            return regOf[x] = d;
        };
        go(root);
    }

    vector<array<int,4>> solve(vector<u64> st, vector<u64> tg, u64 lim, u64 seed, double nz) {
        L = lim; rng.seed(seed); noise = nz; setK();
        for (int r = 0; r < NR; r++) { def[r] = false; used[r] = 0; }
        for (size_t i = 0; i < st.size(); i++) { reg[i] = st[i]; def[i] = true; covered.insert(st[i]); }
        vector<u64> todo; for (u64 t : tg) if (!covered.count(t)) todo.push_back(t);
        for (u64 t : tg) isTarget.insert(t);
        sort(todo.begin(), todo.end()); todo.erase(unique(todo.begin(), todo.end()), todo.end());
        if (boot > 0) {
            u64 mx = 0; for (u64 x : tg) mx = max(mx, x);
            double goal = log2((double)mx) * bootFrac;
            for (int k = 0; k < boot; k++) {
                vector<u64> v; for (int r = 0; r < NR; r++) if (def[r]) v.push_back(reg[r]);
                sort(v.begin(), v.end()); v.erase(unique(v.begin(), v.end()), v.end());
                if (v.size() < 1) break;
                u64 a = v.back(), b = v.size() > 1 ? v[v.size() - 2] : v.back();
                u64 val; char op;
                if (log2((double)a) < goal && (u128)a * b <= L) { val = a * b; op = '*'; }
                else break;
                rebuild(); Plan p; int x = leaf(p, a), y = (a == b) ? x : leaf(p, b); int root = bin(p, op, x, y, val); emit(p, root);
            }
        }
        for (u64 h : hubs) isHub.insert(h);
        for (u64 h : hubs) { if (covered.count(h)) continue; rebuild(); Plan p; int root = plan(h, p, 0); emit(p, root); }
        while (true) {
            vector<u64> rem; for (u64 t : todo) if (!covered.count(t)) rem.push_back(t);
            todo = rem; if (todo.empty()) break;
            rebuild();
            // pick cheapest exact target
            int bc = 9; u64 bt = 0;
            for (u64 t : todo) { int c = exact3(t, nullptr, nullptr, 2); if (c < bc) { bc = c; bt = t; if (c <= 1) break; } }
            if (bc > 2) { for (u64 t : todo) { int c = exact3(t, nullptr, nullptr, 3); if (c < bc) { bc = c; bt = t; } } }
            if (bc > 3) bt = todo[seed % 2 ? todo.size() - 1 : 0];
            if (bc > 3 && nz > 0) bt = todo[rng() % todo.size()];
            Plan p; size_t before = prog.size(); int root = plan(bt, p, 0);
            emit(p, root);
            if (getenv("TRACE")) for (size_t i = before; i < prog.size(); i++) fprintf(stderr, "   %c r%d r%d -> r%d = %llu\n", prog[i][0], prog[i][1], prog[i][2], prog[i][3], reg[prog[i][3]]);
            if (getenv("TRACE")) fprintf(stderr, "t=%llu bc=%d cost=%zu |P|=%zu |S|=%zu\n", bt, bc, prog.size() - before, P.size(), S.size());
        }
        return prog;
    }
};

int main(int argc, char** argv) {
    int runs = argc > 1 ? atoi(argv[1]) : 1;
    string line;
    while (getline(cin, line)) {
        istringstream in(line); string id; u64 L; if (!(in >> id >> L)) continue;
        int ns; in >> ns; vector<u64> s(ns); for (auto& x : s) in >> x;
        int nt; in >> nt; vector<u64> t(nt); for (auto& x : t) in >> x;
        int nh = 0; vector<u64> hubs; if (in >> nh) { hubs.resize(nh); for (auto& x : hubs) in >> x; }
        vector<array<int,4>> best; bool have = false;
        for (int r = 0; r < runs; r++) {
            Solver sv; sv.hubs = hubs; auto pr = sv.solve(s, t, L, r + (getenv("SEED0") ? atoll(getenv("SEED0")) : 0), getenv("NZ") ? atof(getenv("NZ")) : 0);
            if (!have || pr.size() < best.size()) { best = pr; have = true; }
        }
        cout << id << "\t[";
        for (size_t i = 0; i < best.size(); i++) { auto& x = best[i]; cout << (i ? "," : "") << "[\"" << (char)x[0] << "\"," << x[1] << "," << x[2] << "," << x[3] << "]"; }
        cout << "]\n"; cout.flush();
    }
}
