"""Evolutionary search with executable evaluators, after AlphaEvolve (arXiv 2506.13131) and MAP-Elites.

A Space defines the genome: random(rng), mutate(g, rng), cross(a, b, rng) and describe(g), a small tuple that
names the genome's niche. Search keeps one island per context (for PARL: per puzzle cluster). Each island has
  * a population of evaluated genomes with their mean objective vector (lower is better in every component),
  * an elite archive with the best genome per niche, which keeps diverse strategies alive,
  * occasional migration of the best genome from another island.
ask() proposes a genome, tell() reports a measured result. A genome is judged only on real evaluations, and
repeated evaluations are averaged, so a lucky single run does not dominate.
State is plain JSON, so a run can checkpoint and resume.
"""
import json
import random

IMMIGRANT, ELITE, MIGRATE, TOURNAMENT = 0.15, 0.2, 0.05, 3


def dominates(a, b):
    return all(x <= y for x, y in zip(a, b)) and any(x < y for x, y in zip(a, b))


class Search:
    def __init__(self, space, seed=1, population=24, state=None):
        self.space, self.rng, self.size = space, random.Random(seed), population
        self.islands = state["islands"] if state else {}
        self.evaluations = state["evaluations"] if state else 0

    def _island(self, name):
        return self.islands.setdefault(name, {"pop": {}, "elites": {}})

    @staticmethod
    def key(g):
        return json.dumps(g, sort_keys=True)

    def _mean(self, rec):
        return [s / rec["n"] for s in rec["sum"]]

    def _pick(self, pop):
        """Tournament on Pareto rank, then on the first objective."""
        keys = self.rng.sample(sorted(pop), min(TOURNAMENT, len(pop)))
        means = {k: self._mean(pop[k]) for k in keys}
        front = [k for k in keys if not any(dominates(means[o], means[k]) for o in keys if o != k)]
        return min(front, key=lambda k: means[k])

    def ask(self, island):
        isl = self._island(island)
        pop, r = isl["pop"], self.rng.random()
        if len(pop) < 4 or r < IMMIGRANT:
            return self.space.random(self.rng)
        if r < IMMIGRANT + MIGRATE and len(self.islands) > 1:
            other = self.islands[self.rng.choice(sorted(set(self.islands) - {island}))]
            if other["pop"]:
                return json.loads(min(other["pop"], key=lambda k: self._mean(other["pop"][k])))
        if r < IMMIGRANT + MIGRATE + ELITE and isl["elites"]:
            return json.loads(self.rng.choice(sorted(isl["elites"].values())))
        a = json.loads(self._pick(pop))
        if self.rng.random() < 0.3:
            a = self.space.cross(a, json.loads(self._pick(pop)), self.rng)
        return self.space.mutate(a, self.rng)

    def tell(self, island, genome, objectives):
        isl, k = self._island(island), self.key(genome)
        self.evaluations += 1
        rec = isl["pop"].setdefault(k, {"n": 0, "sum": [0.0] * len(objectives)})
        rec["n"] += 1
        rec["sum"] = [s + float(o) for s, o in zip(rec["sum"], objectives)]
        niche = json.dumps(self.space.describe(genome))
        held = isl["elites"].get(niche)
        if held is None or held not in isl["pop"] or self._mean(rec)[0] < self._mean(isl["pop"][held])[0]:
            isl["elites"][niche] = k
        if len(isl["pop"]) > self.size:  # drop the worst genome that is not an elite
            keep = set(isl["elites"].values())
            worst = max((x for x in isl["pop"] if x not in keep), key=lambda x: self._mean(isl["pop"][x])[0],
                        default=None)
            if worst:
                del isl["pop"][worst]

    def best(self, island, min_n=1):
        pop = {k: v for k, v in self._island(island)["pop"].items() if v["n"] >= min_n}
        if not pop:
            return None
        k = min(pop, key=lambda x: self._mean(pop[x])[0])
        return {"genome": json.loads(k), "mean": self._mean(pop[k]), "n": pop[k]["n"]}

    def state(self):
        return {"islands": self.islands, "evaluations": self.evaluations}
