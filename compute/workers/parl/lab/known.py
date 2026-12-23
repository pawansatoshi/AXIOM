"""Idea 1-4 of 23 December 2026, written by the generalist. It beat the plain solver on invented puzzles and lost to our
own helper values on the real ones. The lab's baseline includes it, so a new idea must add something beyond it.
"""
import math, itertools, collections

def helpers(start, targets, limit):
    start = set(start)
    cand = set(start)

    # ---- one‑step results from start values --------------------
    for a, b in itertools.combinations_with_replacement(start, 2):
        # addition / subtraction
        for v in (a + b, a - b, b - a):
            if 1 <= v <= limit:
                cand.add(v)
        # multiplication
        v = a * b
        if 1 <= v <= limit:
            cand.add(v)
        # exact division (integer only)
        if b != 0 and a % b == 0:
            v = a // b
            if 1 <= v <= limit:
                cand.add(v)
        if a != 0 and b % a == 0:
            v = b // a
            if 1 <= v <= limit:
                cand.add(v)

    # ---- common gcds of target pairs ---------------------------
    for x, y in itertools.combinations(targets, 2):
        g = math.gcd(x, y)
        if 1 <= g <= limit:
            cand.add(g)

    # ---- small factors of each target -------------------------
    for t in targets:
        r = int(t**0.5) + 1
        for d in range(2, min(r, 2000)):          # limit factor search
            if t % d == 0:
                if d <= limit:
                    cand.add(d)
                q = t // d
                if q <= limit:
                    cand.add(q)

    # ---- quotients by tiny multipliers -------------------------
    for t in targets:
        for k in range(2, 9):
            if t % k == 0:
                q = t // k
                if q <= limit:
                    cand.add(q)

    # ---- scoring ------------------------------------------------
    score = collections.Counter()
    mult_range = range(1, 9)          # multipliers to try for “near‑multiple”
    off_limit = 2000                  # allowed offset

    for h in cand:
        if h > limit or h < 1:
            continue
        for t in targets:
            # direct divisor
            if t % h == 0:
                score[h] += 1
                continue
            # near‑multiple with small multiplier
            for m in mult_range:
                diff = t - h * m
                if abs(diff) <= off_limit:
                    score[h] += 1
                    break

    # ---- selection ----------------------------------------------
    best = [h for h, _ in score.most_common(24) if score[h] > 1]
    return best[:24] if best else []
