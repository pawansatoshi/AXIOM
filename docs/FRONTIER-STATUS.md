# Frontier intelligence: status and evidence

Updated 2026-12-23. Plain record of what exists, what was measured and what was not. No result here is a projection.

## Built (pull request from branch claude/project-thread-y61zc0)

Roles, task classifier, budgeted dependency graph, measured router, evolutionary search, equal-budget benchmark,
network-isolated sandbox, hash-chained knowledge ledger, gated skill registry with 22 proposed skills, and the PARL
benchmark with its Kaggle workflow. See [compute/frontier/README.md](../compute/frontier/README.md).
Tests: `python3 -m unittest discover -s compute/tests`.

## Measured

| What | Result | Evidence |
|---|---|---|
| Benchmark 1, PARL, 60 real puzzles, 180 CPU s per puzzle and arm, 4 Kaggle cores, seed 1, 1962 solver runs, 91 min | **Online (40 puzzles): no difference.** Evolved better on 16, worse on 15, 9 ties; total 93 instructions longer, 95% interval of the mean -6.1 to +0.8. **Held out (20 puzzles): evolved worse.** Better on 3, worse on 16, total 181 longer, interval -16.9 to -3.9, sign test p = 0.004 | [collect run 51364024597](https://github.com/pawansatoshi/AXIOM/actions/runs/51364024597), `frontier-state` branch, report 2f0ea4ac3acb458a |
| Programs found by benchmark 1 | 29 puzzles got programs shorter than the saved best (22 online, 7 held out; 14 from the evolved arm, 15 from the baseline). All were replayed again and merged: saved best 172190 to 172062 | `parl-state` commit 0d51b85 |
| Benchmark 2, same setup, seed 2, 2247 solver runs | **Online: no clear difference**, evolved better on 22, worse on 16, 2 ties, total 8 shorter, interval -2.2 to +2.4, p = 0.42. **Held out: no difference**, 8 better, 7 worse, 5 ties, total 27 longer, interval -5.4 to +1.6. The held-out loss of benchmark 1 is gone, but no gain is shown | report 32c66009f9b3d9f3 on `frontier-state` |
| Programs found by benchmark 2 | 29 more shorter programs (18 from the evolved arm), replayed and merged: 172062 to 171953 | `parl-state` commit 1a6fd14 |
| Benchmark 3, seed 3, 1866 solver runs (first start crashed on a missing file, fixed in #33) | **Online: no difference**, 17 better, 18 worse, 5 ties, total 28 longer. **Held out: no gain**, 7 better, 12 worse, 1 tie, total 58 longer, interval -6.5 to +0.3, p = 0.36 | report 1b1604dd3ab76306 |
| Programs found by benchmark 3 | 25 shorter programs, replayed and merged: 168488 to 168429 | parl-state, 20:49 UTC |
| Unattended operation | Run 51434949973 at 20:49 UTC was started by the Google engine's GitHub App (axiom-ai-workspace[bot]), not by Claude or a person. It collected benchmark 3, merged its 25 programs and started benchmark 4 (seed 4). GitHub's own schedule then fired once at 21:32 UTC (run 51443072042), the first schedule event ever seen in this repository, and found the run in progress | Actions runs 51434949973, 51443072042 |

Over three benchmarks, evolved settings were better on 55 learning puzzles and worse on 49, and better on 18 unseen
puzzles and worse on 35. **The hypothesis that evolved solver settings beat the worker's random ones is not supported.**
The skill stays `proposed`. The runs are still worth their free compute, because both arms keep finding shorter
programs: 83 merged in three runs. Online, the evolved arm produced 37 of the record programs and the baseline 20;
on unseen puzzles 11 and 15.

What benchmark 1 taught, and what changed for benchmark 2:
* A puzzle is scored by the best of many runs, so the diversity of settings matters more than one best setting.
  The frozen phase used one best genome per cluster, most of them measured once. It now samples among the niche
  elites measured at least twice and keeps 30% random settings.
* Genomes were credited for length against the saved best. They are now credited against the arm's own best so far,
  which is what best-of-runs rewards.
* The evolved-settings skill stays `proposed`: it has not shown a gain.
* Same-machine comparison on 12 invented puzzles, before benchmark 1, showed nothing either way and is not evidence.

## Campaign deadlines, checked 2026-12-23

| Campaign | What the official source says | Source |
|---|---|---|
| FrontierOR | Registration and team formation close 29 December 2026, 23:59 EST (a news article says 27 December; the official page wins). Stage 1 from 4 January 2027, Stage 2 8 to 14 February 2027. An agentic workflow must generate the code; Stage 2 must run without human edits. Main track: organiser sandbox, no network, 2 vCPU, 4 GB, open-source only. Prizes and eligibility not stated on the page | https://frontieror-challenge.com/getting-started |
| Ethereum Proximity Prize | Open until 31 December 2027, 23:59 UTC. Needs a peer-reviewed paper posted on ePrint or arXiv; AI-aided work allowed if humans verify it. Separate live companion challenge at better.codes | https://proximityprize.org/ |
| PARL (Kaggle santa-2026) | Not re-read here: this container cannot reach kaggle.com. Earlier notes still apply: no submission, public programs quarantined | docs/discussions |

Registering for FrontierOR creates an account in the owner's name, so only the owner can do it.

## Not done, and why

* Comparison against other AI agents at an equal token budget: no free API for Claude, ChatGPT or Gemini here.
* Promotion of any skill: waits for the PARL benchmark result.
* 100+ skill profiles and 1000+ ephemeral agents: the registry and team builder support them; only measured ones are added.
