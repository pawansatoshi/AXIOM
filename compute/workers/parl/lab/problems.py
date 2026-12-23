"""Invented puzzles for the lab. No competition data: every number comes from the seeds below.

Four families of shared or unshared structure. The first half is for learning, the second half is held out and only
decides whether an idea is promoted.
"""
import random

FAMILIES = ("bases", "independent", "products", "clusters")


def puzzle(family, seed):
    rng = random.Random(f"{family}-{seed}")
    start = sorted(rng.sample(range(2, 2000), rng.randint(2, 4)))
    count = rng.randint(9, 13)
    if family == "bases":
        b = [rng.randrange(1 << 17, 1 << 21) for _ in range(4)]
        make = lambda: rng.randint(1, 40) * (rng.choice(b) * rng.choice(b) + rng.randint(-50, 50)) + rng.randint(-20, 20)
    elif family == "independent":
        make = lambda: rng.randrange(1 << 28, 1 << 40)
    elif family == "products":
        f = [rng.randrange(20, 900) for _ in range(6)]
        make = lambda: rng.choice(f) * rng.choice(f) * rng.choice(f) * rng.choice(f) + rng.choice([0, 0, 1, start[0]])
    else:
        c = [rng.randrange(1 << 30, 1 << 38) for _ in range(3)]
        make = lambda: rng.choice(c) + rng.randint(-60000, 60000)
    targets = set()
    while len(targets) < count:
        targets.add(make())
    return {"start": start, "targets": sorted(targets - set(start)), "limit": 1 << 50, "registers": 48}


def load(per_family=3):
    """{"learn": puzzles, "held": puzzles}"""
    return {part: {f"{f}-{s}": puzzle(f, s) for f in FAMILIES for s in range(k * per_family, (k + 1) * per_family)}
            for k, part in enumerate(("learn", "held"))}
