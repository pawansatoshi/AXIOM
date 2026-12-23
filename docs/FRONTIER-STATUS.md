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
| PARL: evolved settings vs current worker, equal CPU budget, 60 real puzzles | pending, the first run is started by the push of this branch | `frontier-state` branch, "Frontier bench" workflow runs |
| Same harness on 12 invented puzzles, 12 s per puzzle and arm, 4 cores in a Claude container | 4 better, 4 worse online; 2 better, 2 worse held out. No conclusion: far too small | local run, 2026-12-23 |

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
