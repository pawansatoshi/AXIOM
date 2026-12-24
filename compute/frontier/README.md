# AXIOM frontier intelligence

Implements the first measured part of [docs/AXIOM-FRONTIER-INTELLIGENCE-EXTENSION.md](../../docs/AXIOM-FRONTIER-INTELLIGENCE-EXTENSION.md)
inside the existing compute engine. Python standard library only. It changes nothing in the gateway, the Google
engine, the MCP tools or the PARL background run.

| Module | What it does | Proven by |
|---|---|---|
| `roles.py` | The 31 roles of `shared/roles.json` (coordinator, 6 chiefs, 24 specialists), shared with the Google engine; `team()` picks only the roles a task needs, the fast path uses two | `test_frontier.Roles` |
| `portfolio.py` | Task classifier (fast or deep), dependency graph runner with a budget, router that picks methods by measured quality per cost, best-of-N with early stopping | `test_frontier.Dag` |
| `evolve.py` | Evolutionary search after AlphaEvolve and MAP-Elites: islands per context, elite archive per niche, migration, Pareto tournaments, averaged repeat evaluations, JSON checkpoints | `test_frontier.Evolve` |
| `bench.py` | Equal-budget paired comparison after METR RE-Bench: interleaved arms, failures count as losses, bootstrap interval, sign test, p50/p95 | `test_frontier.Bench` |
| `sandbox.py` | Untrusted code in a separate process: empty environment, isolated interpreter, temporary folder, CPU, memory and file limits, and no network through a network namespace. Refuses to run where no namespace is available | `test_frontier.Sandbox` |
| `ledger.py` | Facts, hypotheses, experiments, policy and strategies kept apart in a hash-chained log; a strategy needs verified supporting experiments and can be retracted | `test_frontier.Ledger` |
| `skills.py`, `catalog.json` | Skill manifests and a gated lifecycle: proposed, sandboxed, tested, reviewed, promoted, then monitored, retired and rolled back. Retrieval by relevance times measured success | `test_frontier.Skills` |

All 22 catalogued skills start as `proposed`. None is promoted without an equal-budget benchmark that shows a gain.
The catalogue covers the PARL methods and the specialist packs the extension names; it is not yet the 100+ profiles of
the mission, and more are added only as each one gets tests.

## PARL benchmark

`compute/workers/parl/frontier_bench.py` compares two arms on the same puzzles, at the same seconds per puzzle, on the
same cores, interleaved:

* `baseline`: `worker.setting()`, the random solver settings the background worker uses now;
* `evolved`: `evolve.Search` with one island per puzzle cluster over every solver option in `solve.cpp`, learning
  only from replayed program lengths.

Phase 1 learns online on a stratified panel. Phase 2 freezes what was learned and compares again on held-out puzzles.
Every program is replayed with `worker.replay`; programs shorter than the saved best are merged into `parl-state`
after a second replay, never replacing a shorter one.

Run: change `compute/frontier/requests/bench.txt` and push, or start the "Frontier bench" workflow. It starts a
private Kaggle CPU notebook, "AXIOM frontier bench", next to the real run (60 puzzles, 180 seconds per puzzle and arm,
about 1.5 hours on 4 cores). The workflow checks every four hours, saves the report on the `frontier-state` branch
and merges shorter programs. Put `[restart]` in the commit message for a new run with the next seed.

What is not done: a live comparison against other AI agents (Claude, ChatGPT, Gemini) at an equal token budget. The
harness supports it, but those APIs have no free tier, and the free Workers AI allowance is shared with PARL research.
