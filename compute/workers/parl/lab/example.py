"""A plain idea that doubles its way to every target. lab.py rehearse runs it to prove that the container works."""


def solve(start, targets, limit):
    s = max(start)
    have, steps = {*start, 1}, [("/", s, s)]

    def add(a, b):
        if a + b not in have:
            have.add(a + b)
            steps.append(("+", a, b))
        return a + b

    def build(t):
        if t in have:
            return t
        half = build(t // 2)
        double = add(half, half)
        return add(double, 1) if t % 2 else double

    for t in sorted(targets):
        build(t)
    return steps
