"""Equal-budget comparisons, after METR RE-Bench: independent arms, identical tasks, identical budgets.

An arm is a function(task, budget, seed) -> {"score": float, "valid": bool, "cost": float, "seconds": float},
lower score is better. Arms are run interleaved on the same tasks with the same seeds, so load and noise fall
on both. The report counts wins and losses per task, a paired bootstrap interval of the mean difference and a
sign test, and never drops a task: an invalid or failed result is counted as a loss for that arm.
"""
import math
import random
import statistics
import time


def sign_test(wins, losses):
    """Two-sided p-value that wins and losses are equally likely, ties left out."""
    n = wins + losses
    if not n:
        return 1.0
    k = min(wins, losses)
    p = sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n
    return min(1.0, 2 * p)


def bootstrap(diffs, seed=1, rounds=4000):
    if not diffs:
        return None, None
    rng = random.Random(seed)
    means = sorted(statistics.fmean(rng.choices(diffs, k=len(diffs))) for _ in range(rounds))
    return means[int(0.025 * rounds)], means[int(0.975 * rounds) - 1]


def percentile(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(q * len(xs)))] if xs else None


def compare(results, a, b):
    """results: {task: {arm: result}}. Positive mean difference means arm b is better than arm a."""
    diffs, wins, losses, ties = [], 0, 0, 0
    for task, r in sorted(results.items()):
        ra, rb = r.get(a), r.get(b)
        sa = ra["score"] if ra and ra["valid"] else math.inf
        sb = rb["score"] if rb and rb["valid"] else math.inf
        if sa == sb:
            ties += 1
        elif sb < sa:
            wins += 1
        else:
            losses += 1
        if math.isfinite(sa) and math.isfinite(sb):
            diffs.append(sa - sb)
    lo, hi = bootstrap(diffs)
    arm = lambda x: [r[x] for r in results.values() if x in r]  # noqa: E731
    stats = {x: {"valid": sum(r["valid"] for r in arm(x)), "tasks": len(arm(x)),
                 "cost": round(sum(r["cost"] for r in arm(x)), 2),
                 "seconds_p50": percentile([r["seconds"] for r in arm(x)], 0.5),
                 "seconds_p95": percentile([r["seconds"] for r in arm(x)], 0.95)} for x in (a, b)}
    return {"baseline": a, "candidate": b, "tasks": len(results), "candidate_better": wins,
            "candidate_worse": losses, "ties": ties, "mean_gain": statistics.fmean(diffs) if diffs else None,
            "total_gain": sum(diffs), "ci95": [lo, hi], "sign_p": sign_test(wins, losses), "arms": stats}


def run(tasks, arms, budget, seed=1, on_result=None):
    """Run every arm on every task. arms: {name: fn}. Order alternates per task so neither arm always goes first."""
    results = {}
    names = sorted(arms)
    for n, task in enumerate(tasks):
        order = names if n % 2 == 0 else names[::-1]
        for name in order:
            t = time.time()
            try:
                r = arms[name](task, budget, seed + n)
            except Exception as e:  # a crash is a loss, not a skipped task
                r = {"score": math.inf, "valid": False, "cost": budget, "error": repr(e)[:200]}
            r.setdefault("seconds", round(time.time() - t, 3))
            results.setdefault(task["id"] if isinstance(task, dict) else task, {})[name] = r
            if on_result:
                on_result(task, name, r)
    return results
