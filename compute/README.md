# Compute engine

Python 3.11+, standard library only. Run the tests with `python3 -m unittest discover -s compute/tests` from the repository root.

Heavy, resumable computation in Python. It is separate from the Google engine, gateway and dashboard in pull request 1,
and does not depend on them.

## Where things live

| What | Where |
|---|---|
| Code | `compute/` in this private repository |
| State, checkpoints, competition data | the private workspace folder, never a repository |
| Kaggle credential | the Claude environment's network secret, or the repository secret for background runs |

Each repository gets one folder with `CURRENT_STATE.json`, `TASK_QUEUE.json`, `BEST_RESULTS.json`,
`EXPERIMENT_HISTORY.jsonl`, `RECOVERY_MANIFEST.json`, `RESOURCE_USAGE.json` and its campaigns.

## Guarantees

* JSON state is replaced atomically. History is append-only.
* `Project.promote` runs the verifier under a lease and accepts only a strictly better score. Older checkpoints stay.
* `Project.recover` checks the SHA-256 and falls back to the next best intact checkpoint.
* A queue job has one owner. If its heartbeat lapses it is retried, at most three times.
* Adding a job key twice does nothing.

## PARL

```sh
W="<workspace folder>"; S="<private santa-2026 folder with official/ and solver/>"
python3 compute/workers/parl/campaign.py "$W" "$S" import     # take in new checkpoints from other agents
python3 compute/workers/parl/campaign.py "$W" "$S" local --out /tmp/run --seconds 900
python3 compute/workers/parl/campaign.py "$W" "$S" publish    # refresh compute/workers/parl/job/, then commit it
python3 compute/workers/parl/campaign.py "$W" "$S" pull       # merge results from the background job
```

`import` reads only `checkpoints/` and skips files it has already merged. `local` resumes with the same `--out`.
Every program is replayed before it is merged.

## Background runs without Claude

`.github/workflows/parl-background.yml` runs every three hours for about a minute. It checks one private Kaggle CPU
notebook with internet off. When the notebook has finished, the workflow replays every new program, merges the shorter
ones, saves them on the `parl-state` branch and starts the next 11-hour run. The first run is a five-minute trial.

* `parl-state` holds `best.csv` (the verified best programs) and `history.jsonl` (one line per run).
* `job/` holds the solver, helper values and best programs from `publish`. Merging a new `job/` to `main` feeds the next
  run, and a worse program never replaces a better one.
* Stop: set the repository variable `PARL_BACKGROUND` to `off`, or cancel the notebook on Kaggle.
* A failed run is retried. After three failures in a row the workflow stops launching and shows an error. Continue by
  running the workflow by hand with "restart" ticked.
* Both places hold private competition work, so the workflow refuses to run if this repository is not private.
* Nothing here can submit to the competition.

## Frontier intelligence

`compute/frontier/` holds the roles, skill registry, evolutionary search, sandbox, ledger and equal-budget benchmark
harness. See [frontier/README.md](frontier/README.md). `.github/workflows/frontier-bench.yml` runs the PARL benchmark
in its own private Kaggle notebook and never touches the background run's notebook.

## Cost rules

Kaggle CPU notebooks, about 240 GitHub Actions minutes a month, and this container. Google Cloud is not used: its
billing state has not been verified, and its free machine is far smaller than a Kaggle session.

## PARL lab

`parl-lab.yml` runs every four hours. Free AI writes helper ideas or whole solvers for invented puzzles, and an
isolated container without network or secrets measures them. An idea goes on to the Kaggle run only if, on held-out
puzzles, it adds more than one more ordinary solver run. `team.json` holds the roles. One generalist working alone is
the control group. The state is on the `lab-state` branch.

Prompts are marked confidential, and AXIOM sends them only to providers approved for that, now Cloudflare. The lab asks
nothing if the running engine cannot promise it (`privacy_routing` in `provider_list`) and another provider is enabled.
It also pauses when this month's estimated GitHub minutes reach the limit in the workflow.

## FrontierOR

See [workers/frontieror/README.md](workers/frontieror/README.md). `optkit/` is the solver kit and can be used by any campaign.
